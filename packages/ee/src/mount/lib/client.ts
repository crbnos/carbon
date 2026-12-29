// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLogger } from "@carbon/logger";
import axios, { type AxiosInstance } from "axios";
import { resolveIntegrationSecrets } from "../../integrations/secrets";
import {
  isHttpsUrl,
  MOUNT_API_VERSION,
  MOUNT_DEFAULT_BASE_URL
} from "./constants";
import {
  describeHealthcheckFailure,
  type MountHealthcheckStep,
  toMountApiError
} from "./errors";
import {
  type MountEnumValue,
  MountEnumDefinitionSchema,
  MountEnumValueSchema,
  type MountIssue,
  MountIssueDefinitionSchema,
  type MountIssueField,
  MountIssueFieldSchema,
  MountIssueSchema,
  type MountIssueStatus,
  MountIssueStatusSchema,
  type MountIssueType,
  MountIssueTypeSchema,
  MountMemberSchema,
  type MountObjectField,
  MountObjectFieldSchema
} from "./nc-types";
import { getMountIntegration, MOUNT_INTEGRATION_ID } from "./service";
import {
  MountApiError,
  type MountChange,
  type MountCompany,
  type MountCompanyInput,
  MountCompanySchema,
  type MountCompanyType,
  MountCompanyTypeSchema,
  MountDomainSchema,
  MountNotFoundError,
  type MountObject,
  type MountObjectDefinition,
  MountObjectDefinitionSchema,
  type MountObjectInput,
  MountObjectSchema
} from "./types";

const logger = getLogger("ee", "mount");

type MountSettings = {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
  tenant: string;
  scope?: string;
};

type CachedToken = {
  accessToken: string;
  expiresAt: number;
  connection: string;
  /**
   * A 403 on this token is Mount's real answer: the token was issued for a
   * health check or right after a 403, so it already carries the client's
   * current Member ID and permissions.
   */
  forbiddenIsFinal: boolean;
};

const TOKEN_EXPIRY_MARGIN_MS = 60_000;

export class MountClient {
  instance: AxiosInstance;
  private tokens = new Map<string, CachedToken>();
  /** One pending exchange per company, shared by concurrent callers. */
  private inflight = new Map<
    string,
    { connection: string; exchange: Promise<string> }
  >();
  /** Domain setting (identifier or title) -> id, per company. */
  private domainIds = new Map<string, string>();
  /** Companies whose next token is exchanged because of a 403. */
  private reissueAfterForbidden = new Set<string>();

  constructor() {
    this.instance = axios.create({
      headers: { "Content-Type": "application/json" },
      // Concurrent callers share one token exchange; a hung endpoint must
      // reject eventually or all of them wait on it.
      timeout: MOUNT_REQUEST_TIMEOUT_MS,
      // Every request carries the client secret or a bearer token, and a
      // 307/308 would resend them to wherever it points, another host or
      // plain HTTP. Mount's API has no reason to redirect, so none are
      // followed: a 3xx fails like any other error.
      maxRedirects: 0
    });
  }

  private async getAccessToken(
    companyId: string,
    settings: MountSettings,
    { force = false }: { force?: boolean } = {}
  ): Promise<string> {
    const connection = connectionKey(settings);
    const cached = this.tokens.get(companyId);
    if (
      !force &&
      cached &&
      cached.connection === connection &&
      cached.expiresAt - TOKEN_EXPIRY_MARGIN_MS > Date.now()
    ) {
      return cached.accessToken;
    }

    // A publish run resolves its settings with several requests at once;
    // without this each of them would exchange its own token.
    const pending = this.inflight.get(companyId);
    if (!force && pending?.connection === connection) {
      return await pending.exchange;
    }

    const forbiddenIsFinal =
      force || this.reissueAfterForbidden.delete(companyId);
    const exchange = this.exchangeToken(
      companyId,
      settings,
      connection,
      forbiddenIsFinal
    );
    this.inflight.set(companyId, { connection, exchange });
    try {
      return await exchange;
    } finally {
      if (this.inflight.get(companyId)?.exchange === exchange) {
        this.inflight.delete(companyId);
      }
    }
  }

  private async exchangeToken(
    companyId: string,
    settings: MountSettings,
    connection: string,
    forbiddenIsFinal: boolean
  ): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: settings.clientId,
      client_secret: settings.clientSecret
    });

    const response = await this.instance
      .request<{
        accessToken: string;
        expiresAt: string;
      }>({
        method: "POST",
        baseURL: settings.baseUrl || MOUNT_DEFAULT_BASE_URL,
        url: "/auth/v2/token",
        data: body.toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Tenant": settings.tenant
        }
      })
      .catch((error) => {
        throw toMountApiError(error);
      });

    const { accessToken, expiresAt } = response.data;
    if (!accessToken) {
      throw new Error("Mount token endpoint returned no access token");
    }

    this.tokens.set(companyId, {
      accessToken,
      expiresAt: Date.parse(expiresAt),
      connection,
      forbiddenIsFinal
    });

    return accessToken;
  }

  invalidateToken(companyId: string) {
    this.tokens.delete(companyId);
  }

  async getSettings(companyId: string): Promise<MountSettings> {
    const serviceRole = getCarbonServiceRole();
    const { data } = await getMountIntegration(serviceRole, companyId);
    const integration = data?.[0];

    if (!integration) {
      throw new Error("Mount integration not found for company");
    }

    const metadata = (await resolveIntegrationSecrets(
      serviceRole,
      companyId,
      MOUNT_INTEGRATION_ID,
      integration.metadata,
      integration.secretRef
    )) as MountSettings;

    if (!metadata?.clientSecret) {
      throw new Error("Mount integration is missing a client secret");
    }

    if (!metadata?.clientId) {
      throw new Error("Mount integration is missing a client ID");
    }

    // Also enforced by the settings schema; checked here for values saved
    // before that, since the secret is sent to this URL.
    if (!isHttpsUrl(metadata.baseUrl || MOUNT_DEFAULT_BASE_URL)) {
      throw new Error("Mount API URL must use HTTPS");
    }

    return metadata;
  }

  /**
   * `X-Domain-Id` only filters when it carries the domain's id; any other
   * value is silently ignored and the request runs tenant-wide. Users know a
   * domain by its identifier (the `qa` in its URL) or its title, so the
   * setting takes either and is resolved here. An unmatched value fails every
   * request, which surfaces as an unhealthy integration instead of an
   * unfiltered one.
   */
  private async resolveDomainId(
    companyId: string,
    settings: MountSettings
  ): Promise<string | null> {
    const scope = settings.scope?.trim();
    if (!scope) return null;
    if (UUID_PATTERN.test(scope)) return scope;

    const key = `${companyId}:${connectionKey(settings)}:${scope}`;
    const cached = this.domainIds.get(key);
    if (cached) return cached;

    const domains = await this.request<unknown[]>(
      companyId,
      { method: "GET", path: "/Domains" },
      { withDomain: false }
    );
    const wanted = scope.toLowerCase();
    const match = MountDomainSchema.array()
      .parse(domains)
      .find(
        (domain) =>
          domain.identifier?.toLowerCase() === wanted ||
          domain.title.toLowerCase() === wanted
      );

    if (!match) {
      throw new Error(
        `Mount domain "${scope}" not found. Use its identifier or title, as listed in Mount.`
      );
    }

    this.domainIds.set(key, match.id);
    return match.id;
  }

  private async request<T>(
    companyId: string,
    config: {
      method: "GET" | "POST" | "PATCH" | "DELETE";
      path: string;
      params?: Record<string, string | number>;
      data?: unknown;
      headers?: Record<string, string>;
    },
    {
      retryOnUnauthorized = true,
      withDomain = true
    }: { retryOnUnauthorized?: boolean; withDomain?: boolean } = {}
  ): Promise<T> {
    const settings = await this.getSettings(companyId);
    const accessToken = await this.getAccessToken(companyId, settings);
    // Read with the token, not when its request fails: by then another
    // request may have replaced it with one whose 403 is final.
    const cached = this.tokens.get(companyId);
    const forbiddenIsFinal =
      cached?.accessToken === accessToken && cached.forbiddenIsFinal;
    const domainId = withDomain
      ? await this.resolveDomainId(companyId, settings)
      : null;

    try {
      const response = await this.instance.request<T>({
        method: config.method,
        baseURL: settings.baseUrl || MOUNT_DEFAULT_BASE_URL,
        url: config.path,
        params: config.params,
        data: config.data,
        headers: {
          // First, so a caller's header never replaces the credentials or
          // the pinned version below.
          ...config.headers,
          Authorization: `Bearer ${accessToken}`,
          // Optional, and defaults to `latest` when omitted — which is exactly
          // how a breaking change arrives unannounced. Always pinned.
          "Api-Version": MOUNT_API_VERSION,
          "X-Tenant": settings.tenant,
          ...(domainId ? { "X-Domain-Id": domainId } : {})
        }
      });

      return response.data;
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      // A token revoked or invalidated mid-life reads as 401. Re-exchange once
      // and replay; a second 401 is a real credential problem, not staleness.
      // Mount fixes a token's member when it issues it, so a 403 can also be a
      // token from before an admin set the client's Member ID or granted that
      // member access. Re-exchange once per token for that; a 403 on a token
      // issued after one is a real permission problem.
      const staleForbidden = status === 403 && !forbiddenIsFinal;
      if (retryOnUnauthorized && (status === 401 || staleForbidden)) {
        // When another request already replaced this token, replay with
        // that one instead of exchanging again.
        if (this.tokens.get(companyId)?.accessToken === accessToken) {
          this.invalidateToken(companyId);
          if (staleForbidden) this.reissueAfterForbidden.add(companyId);
        }
        return await this.request<T>(companyId, config, {
          retryOnUnauthorized: false,
          withDomain
        });
      }
      throw toMountApiError(error);
    }
  }

  /**
   * Whether Carbon can reach the tenant with the saved settings and, when it
   * cannot, why. Always exchanges a new token: a cached one says whether the
   * connection worked when it was issued, and fixes made in Mount, such as
   * setting the client's Member ID, only reach a new token.
   */
  async healthcheck(
    companyId: string
  ): Promise<{ healthy: boolean; reason?: string }> {
    let step: MountHealthcheckStep = "settings";
    try {
      const settings = await this.getSettings(companyId);
      step = "token";
      await this.getAccessToken(companyId, settings, { force: true });
      step = "read";
      await this.request(companyId, {
        method: "GET",
        path: "/Companies",
        params: { $top: 1 }
      });
      return { healthy: true };
    } catch (error) {
      logger.error("Mount healthcheck failed", { companyId, step, error });
      return {
        healthy: false,
        reason: describeHealthcheckFailure(step, error)
      };
    }
  }

  async listObjectDefinitions(
    companyId: string
  ): Promise<MountObjectDefinition[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/ObjectDefinitions"
    });
    return MountObjectDefinitionSchema.array().parse(data);
  }

  async findObjectDefinitionBySlug(
    companyId: string,
    slug: string
  ): Promise<MountObjectDefinition | null> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/ObjectDefinitions",
      params: { $filter: `slug eq '${escapeODataString(slug)}'` }
    });
    const [match] = MountObjectDefinitionSchema.array().parse(data);
    return match ?? null;
  }

  async listCompanyTypes(companyId: string): Promise<MountCompanyType[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/CompanyTypes"
    });
    return MountCompanyTypeSchema.array().parse(data);
  }

  async findCompaniesByIdentifier(
    companyId: string,
    identifier: string
  ): Promise<MountCompany[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/Companies",
      params: { $filter: `identifier eq '${escapeODataString(identifier)}'` }
    });
    return MountCompanySchema.array().parse(data);
  }

  async createCompany(
    companyId: string,
    input: MountCompanyInput
  ): Promise<MountCompany> {
    const data = await this.request<unknown>(companyId, {
      method: "POST",
      path: "/Companies",
      data: input
    });
    return MountCompanySchema.parse(data);
  }

  async updateCompany(
    companyId: string,
    mountId: string,
    input: Partial<MountCompanyInput>
  ): Promise<MountChange[]> {
    return await this.patch(companyId, "Companies", mountId, input);
  }

  async findObjectsByIdentifier(
    companyId: string,
    definitionId: string,
    identifier: string
  ): Promise<MountObject[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/Objects",
      params: {
        $filter: `definitionId eq ${definitionId} and identifier eq '${escapeODataString(
          identifier
        )}'`
      }
    });
    return MountObjectSchema.array().parse(data);
  }

  async createObject(
    companyId: string,
    input: MountObjectInput
  ): Promise<MountObject> {
    const data = await this.request<unknown>(companyId, {
      method: "POST",
      path: "/Objects",
      data: input
    });
    return MountObjectSchema.parse(data);
  }

  async updateObject(
    companyId: string,
    mountId: string,
    input: Partial<MountObjectInput>
  ): Promise<MountChange[]> {
    return await this.patch(companyId, "Objects", mountId, input);
  }

  async listIssueDefinitions(companyId: string) {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/IssueDefinitions"
    });
    return MountIssueDefinitionSchema.array().parse(data);
  }

  /** Read whole and filtered here: the filtered read was not tested on Mount. */
  async listIssueFields(
    companyId: string,
    definitionId: string
  ): Promise<MountIssueField[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/IssueDefinitionFields"
    });
    return MountIssueFieldSchema.array()
      .parse(data)
      .filter((field) => field.definitionId === definitionId);
  }

  async createIssueField(
    companyId: string,
    input: {
      definitionId: string;
      title: string;
      valueType: string;
      helpText?: string;
      enumDefinitionId?: string;
      selectorOptions?: Record<string, unknown>;
      twoWayRelation?: boolean;
    }
  ): Promise<MountIssueField> {
    const data = await this.request<unknown>(companyId, {
      method: "POST",
      path: "/IssueDefinitionFields",
      data: { enabled: true, ...input }
    });
    return MountIssueFieldSchema.parse(data);
  }

  async updateIssueField(
    companyId: string,
    fieldId: string,
    input: { helpText: string }
  ): Promise<MountChange[]> {
    return await this.request<MountChange[]>(companyId, {
      method: "PATCH",
      path: `/IssueDefinitionFields/${fieldId}`,
      data: input
    });
  }

  async listIssueStatuses(
    companyId: string,
    definitionId: string
  ): Promise<MountIssueStatus[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/IssueStatuses"
    });
    return MountIssueStatusSchema.array()
      .parse(data)
      .filter((status) => status.definitionId === definitionId);
  }

  async listIssueTypes(
    companyId: string,
    definitionId: string
  ): Promise<MountIssueType[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/IssueTypes",
      params: { $expand: "definitions" }
    });
    return MountIssueTypeSchema.array()
      .parse(data)
      .filter((type) =>
        (type.definitions ?? []).some((def) => def.id === definitionId)
      );
  }

  async listEnumDefinitions(companyId: string) {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/EnumDefinitions"
    });
    return MountEnumDefinitionSchema.array().parse(data);
  }

  async createEnumDefinition(companyId: string, title: string) {
    const data = await this.request<unknown>(companyId, {
      method: "POST",
      path: "/EnumDefinitions",
      data: { title }
    });
    return MountEnumDefinitionSchema.parse(data);
  }

  async listEnumValues(
    companyId: string,
    enumDefinitionId: string
  ): Promise<MountEnumValue[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/EnumValues",
      params: { $filter: `definitionId eq ${enumDefinitionId}` }
    });
    return MountEnumValueSchema.array().parse(data);
  }

  async createEnumValue(
    companyId: string,
    input: {
      definitionId: string;
      title: string;
      description: string;
      sort: number;
    }
  ): Promise<MountEnumValue> {
    const data = await this.request<unknown>(companyId, {
      method: "POST",
      path: "/EnumValues",
      data: input
    });
    return MountEnumValueSchema.parse(data);
  }

  async updateEnumValue(
    companyId: string,
    valueId: string,
    input: { description: string }
  ): Promise<MountChange[]> {
    return await this.request<MountChange[]>(companyId, {
      method: "PATCH",
      path: `/EnumValues/${valueId}`,
      data: input
    });
  }

  async listObjectFields(
    companyId: string,
    definitionId: string
  ): Promise<MountObjectField[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/ObjectFieldDefinitions"
    });
    return MountObjectFieldSchema.array()
      .parse(data)
      .filter((field) => field.definitionId === definitionId);
  }

  /**
   * One page of a template's NCs, oldest change first. `GET /Issues/{id}` is
   * closed to API clients, so every read goes through this list.
   */
  async listIssues(
    companyId: string,
    definitionId: string,
    {
      filter,
      top = MOUNT_ISSUE_PAGE_SIZE,
      skip = 0
    }: { filter?: string; top?: number; skip?: number } = {}
  ): Promise<MountIssue[]> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/Issues",
      params: {
        $filter: [`definitionId eq ${definitionId}`, filter]
          .filter(Boolean)
          .join(" and "),
        // The id breaks ties, so a page boundary between NCs changed at the
        // same instant neither skips nor repeats one.
        $orderby: "updatedAt asc,id asc",
        $top: top,
        $skip: skip
      },
      headers: { "X-DefinitionId": definitionId }
    });
    return MountIssueSchema.array().parse(data);
  }

  async findIssuesByIdentifier(
    companyId: string,
    definitionId: string,
    identifier: string
  ): Promise<MountIssue[]> {
    return await this.listIssues(companyId, definitionId, {
      filter: `identifier eq '${escapeODataString(identifier)}'`
    });
  }

  /** The template goes in the body: Mount ignores it in the header alone. */
  async createIssue(
    companyId: string,
    definitionId: string,
    input: Record<string, unknown>
  ): Promise<MountIssue> {
    const data = await this.request<unknown>(companyId, {
      method: "POST",
      path: "/Issues",
      data: { ...input, definitionId },
      headers: { "X-DefinitionId": definitionId }
    });
    return MountIssueSchema.parse(data);
  }

  async updateIssue(
    companyId: string,
    definitionId: string,
    mountId: string,
    input: Record<string, unknown>
  ): Promise<MountChange[]> {
    return await this.patch(companyId, "Issues", mountId, input, {
      "X-DefinitionId": definitionId
    });
  }

  async findObjectById(
    companyId: string,
    definitionId: string,
    mountId: string
  ): Promise<Record<string, unknown> | null> {
    const data = await this.request<Record<string, unknown>[]>(companyId, {
      method: "GET",
      path: "/Objects",
      params: { $filter: `id eq ${mountId}` },
      headers: { "X-DefinitionId": definitionId }
    });
    return data?.[0] ?? null;
  }

  async updateObjectFields(
    companyId: string,
    definitionId: string,
    mountId: string,
    input: Record<string, unknown>
  ): Promise<MountChange[]> {
    return await this.patch(companyId, "Objects", mountId, input, {
      "X-DefinitionId": definitionId
    });
  }

  async findMemberName(
    companyId: string,
    memberId: string
  ): Promise<string | null> {
    const data = await this.request<unknown[]>(companyId, {
      method: "GET",
      path: "/Members",
      params: { $filter: `id eq ${memberId}`, $top: 1 }
    });
    const [member] = MountMemberSchema.array().parse(data);
    return member?.name ?? null;
  }

  /**
   * PATCH answers with the list of changed fields, not the record, so there
   * is nothing to parse into a Company or Object. A 404 means the record was
   * deleted in Mount, which the caller handles by publishing it again.
   */
  private async patch(
    companyId: string,
    collection: "Companies" | "Objects" | "Issues",
    mountId: string,
    input: unknown,
    headers?: Record<string, string>
  ): Promise<MountChange[]> {
    try {
      return await this.request<MountChange[]>(companyId, {
        method: "PATCH",
        path: `/${collection}/${mountId}`,
        data: input,
        headers
      });
    } catch (error) {
      if (error instanceof MountApiError && error.status === 404) {
        throw new MountNotFoundError(collection, mountId);
      }
      throw error;
    }
  }
}

function connectionKey(settings: MountSettings) {
  return [
    settings.baseUrl || MOUNT_DEFAULT_BASE_URL,
    settings.tenant,
    settings.clientId,
    settings.clientSecret
  ].join("\u0000");
}

const MOUNT_REQUEST_TIMEOUT_MS = 30_000;

export const MOUNT_ISSUE_PAGE_SIZE = 100;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function escapeODataString(value: string) {
  return value.replace(/'/g, "''");
}

let mountClient: MountClient | null = null;

export function getMountClient() {
  if (!mountClient) {
    mountClient = new MountClient();
  }
  return mountClient;
}
