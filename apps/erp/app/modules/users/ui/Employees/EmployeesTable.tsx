// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { subjectGates } from "@carbon/ee/permission-grants";
import {
  Badge,
  Checkbox,
  DropdownMenuContent,
  DropdownMenuItem,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure
} from "@carbon/react";
import { isConsoleOperatorEmail } from "@carbon/utils/const";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import {
  LuBan,
  LuBriefcase,
  LuMail,
  LuMailCheck,
  LuPencil,
  LuShield,
  LuShieldCheck,
  LuShieldOff,
  LuToggleRight,
  LuUser,
  LuUserCheck
} from "react-icons/lu";
import { useNavigate } from "react-router";
import { EmployeeAvatar, Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type {
  AllMatchingSelection,
  BulkActionScope,
  InfiniteOptions
} from "~/components/Table";
import { usePermissions, useUrlParams, useUser } from "~/hooks";
import { useSettings } from "~/hooks/useSettings";
import type { Employee } from "~/modules/users/types";
import {
  BulkEditPermissionsForm,
  DeactivateUsersModal,
  ResendInviteModal,
  RevokeInviteModal
} from "~/modules/users/ui";
import { useBulkUserActionFetcher } from "~/modules/users/ui/components/AllMatchingUsers";
import {
  bulkPermissionsGate,
  canBulkActOnUser,
  deactivateUsersGate,
  nonOperatorPinResetPermission,
  resendInvitesGate
} from "~/modules/users/users.models";
import type { ListItem } from "~/types";
import { path } from "~/utils/path";

type EmployeesTableProps = {
  data: Employee[];
  count: number;
  infinite: InfiniteOptions;
  employeeTypes: ListItem[];
  unrevokedInviteEmails: string[];
  mfaEnrolledUserIds: string[];
  /** The people an identity provider manages over SCIM. */
  scimManagedUserIds: string[];
  /** A scrap approval rule is on: approvers need a console PIN to sign. */
  scrapApproverPins?: boolean;
};

const defaultColumnVisibility = {
  user_firstName: false,
  user_lastName: false
};

const EmployeesTable = memo(
  ({
    data,
    count,
    infinite,
    employeeTypes,
    unrevokedInviteEmails,
    mfaEnrolledUserIds,
    scimManagedUserIds,
    scrapApproverPins = false
  }: EmployeesTableProps) => {
    const { t } = useLingui();
    const navigate = useNavigate();
    const permissions = usePermissions();
    const settings = useSettings();
    const [params] = useUrlParams();
    const { id: currentUserId } = useUser();

    const employeeTypesById = useMemo(
      () =>
        employeeTypes.reduce<Record<string, ListItem>>((acc, type) => {
          acc[type.id] = type;
          return acc;
        }, {}),
      [employeeTypes]
    );

    const unrevokedInviteSet = useMemo(
      () => new Set(unrevokedInviteEmails),
      [unrevokedInviteEmails]
    );

    const requireMfa = settings.requireMfa === true;

    const mfaEnrolledSet = useMemo(
      () => new Set(mfaEnrolledUserIds),
      [mfaEnrolledUserIds]
    );

    const scimManagedSet = useMemo(
      () => new Set(scimManagedUserIds),
      [scimManagedUserIds]
    );

    const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
    // Set when a bulk action applies to every matching user of the list.
    const [bulkAllMatching, setBulkAllMatching] =
      useState<AllMatchingSelection | null>(null);
    const allMatchingFetcher = useBulkUserActionFetcher();

    const bulkEditDrawer = useDisclosure();
    const deactivateEmployeeModal = useDisclosure();
    const resendInviteModal = useDisclosure();
    const revokeInviteModal = useDisclosure();

    const canEdit = permissions.has(subjectGates("Edit").person);

    const columns = useMemo<ColumnDef<(typeof data)[number]>[]>(() => {
      return [
        {
          header: t`User`,
          cell: ({ row }) => (
            <Hyperlink
              className={row.original.active === true ? "" : "opacity-70"}
              to={`${path.to.employeeAccount(
                row.original.id!
              )}?${params.toString()}`}
            >
              <EmployeeAvatar size="sm" employeeId={row.original.id} />
            </Hyperlink>
          ),

          meta: {
            mobile: "P1",
            icon: <LuUser />
          }
        },

        {
          accessorKey: "firstName",
          header: t`First Name`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuUserCheck />
          }
        },
        {
          accessorKey: "lastName",
          header: t`Last Name`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuUserCheck />
          }
        },
        {
          accessorKey: "email",
          header: t`Email`,
          cell: (item) => {
            const email = item.getValue<string>();
            if (isConsoleOperatorEmail(email)) {
              return (
                <Badge variant="secondary">
                  <Trans>Console Operator</Trans>
                </Badge>
              );
            }
            return email;
          },
          meta: {
            mobile: "P3",
            icon: <LuMail />
          }
        },
        {
          id: "employeeTypeId",
          header: t`Employee Type`,
          cell: ({ row }) => (
            <Enumerable
              value={
                employeeTypesById[row.original.employeeTypeId!]?.name ?? ""
              }
            />
          ),
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: employeeTypes.map((type) => ({
                value: type.id,
                label: <Enumerable value={type.name} />
              }))
            },
            icon: <LuBriefcase />
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: (item) => {
            const status = item.getValue<
              "Active" | "Invited" | "Inactive" | null
            >();
            const statusBadge =
              status === "Active" ? (
                <Badge variant="green">{t`Active`}</Badge>
              ) : status === "Invited" ? (
                <Badge variant="yellow">{t`Invited`}</Badge>
              ) : (
                <Badge variant="secondary">{t`Inactive`}</Badge>
              );
            if (!scimManagedSet.has(item.row.original.id!)) return statusBadge;
            return (
              <HStack spacing={1}>
                {statusBadge}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge variant="outline">SCIM</Badge>
                  </TooltipTrigger>
                  <TooltipContent>
                    <Trans>
                      Managed by your identity provider. Changes made here to
                      their name, active state or employee type can be
                      overwritten on its next update.
                    </Trans>
                  </TooltipContent>
                </Tooltip>
              </HStack>
            );
          },
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: [
                { value: "Active", label: t`Active` },
                { value: "Invited", label: t`Invited` },
                { value: "Inactive", label: t`Inactive` }
              ]
            },
            icon: <LuUserCheck />
          }
        },
        // Only meaningful once the company enforces it; otherwise the column
        // is a wall of "Not set up" for a policy nobody opted into.
        ...(requireMfa
          ? ([
              {
                id: "mfa",
                header: t`Two-Factor`,
                cell: ({ row }) => {
                  // Console operators cannot sign in, so 2FA is not applicable.
                  if (isConsoleOperatorEmail(row.original.email)) {
                    return null;
                  }
                  return mfaEnrolledSet.has(row.original.id!) ? (
                    <Badge variant="green">{t`Enabled`}</Badge>
                  ) : (
                    <Badge variant="secondary">{t`Not set up`}</Badge>
                  );
                },
                meta: {
                  icon: <LuShieldCheck />,
                  exportValue: (row: (typeof data)[number]) =>
                    mfaEnrolledSet.has(row.id!) ? "Enabled" : "Not set up"
                }
              }
            ] as ColumnDef<(typeof data)[number]>[])
          : []),
        {
          accessorKey: "active",
          header: t`Active`,
          cell: (item) => {
            const isActive = item.getValue<boolean>();
            const status = item.row.original.status;
            const email = item.row.original.email;
            return (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="w-fit">
                    <Checkbox
                      isChecked={isActive}
                      aria-label={t`Active: ${email}`}
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  {isActive ? (
                    <Trans>
                      To deactivate, use the row menu and choose Deactivate
                      Account.
                    </Trans>
                  ) : status === "Invited" ? (
                    <Trans>
                      An invitation is pending. They become active once they
                      accept it.
                    </Trans>
                  ) : (
                    <Trans>
                      To reactivate, use the row menu and choose Send Invite.
                      The employee becomes active once they accept.
                    </Trans>
                  )}
                </TooltipContent>
              </Tooltip>
            );
          },
          meta: {
            icon: <LuToggleRight />
          }
        }
      ];
      // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    }, [params, mfaEnrolledSet, requireMfa, scimManagedSet]);

    const renderActions = useCallback(
      (selectedRows: typeof data, scope?: BulkActionScope) => {
        // Every matching user: the background job applies the same rules
        // (`canBulkActOnUser`) to each matching row and skips the rest.
        const allMatching = scope?.allMatching ?? null;
        const rules = {
          actorId: currentUserId,
          unrevokedInviteEmails: unrevokedInviteSet
        };
        const usersFor = (action: "permissions" | "invite" | "deactivate") =>
          selectedRows
            .filter((row) => canBulkActOnUser(action, row, rules))
            .map((row) => row.id!);
        const open = (
          action: "permissions" | "invite" | "deactivate",
          onOpen: () => void
        ) => {
          setBulkAllMatching(allMatching);
          setSelectedUserIds(allMatching ? [] : usersFor(action));
          onOpen();
        };
        return (
          <DropdownMenuContent>
            <DropdownMenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              onClick={() => open("permissions", bulkEditDrawer.onOpen)}
              disabled={
                !permissions.has(bulkPermissionsGate) ||
                (!allMatching && usersFor("permissions").length === 0)
              }
            >
              <LuShield className="mr-2 h-4 w-4" />
              <span>
                <Trans>Edit Permissions</Trans>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => open("invite", resendInviteModal.onOpen)}
              disabled={
                !permissions.has(resendInvitesGate) ||
                (!allMatching && usersFor("invite").length === 0)
              }
            >
              <LuMailCheck className="mr-2 h-4 w-4" />
              <span>
                <Trans>Send Invite</Trans>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => open("deactivate", deactivateEmployeeModal.onOpen)}
              disabled={
                !permissions.has(deactivateUsersGate) ||
                (!allMatching && usersFor("deactivate").length === 0)
              }
            >
              <LuBan className="mr-2 h-4 w-4" />
              <span>
                <Trans>Deactivate Users</Trans>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        );
      },
      [
        permissions,
        bulkEditDrawer,
        deactivateEmployeeModal,
        resendInviteModal,
        unrevokedInviteSet,
        currentUserId
      ]
    );

    const renderContextMenu = useCallback(
      (row: (typeof data)[number]) => {
        const hasUnrevokedInvite =
          !!row.email && unrevokedInviteSet.has(row.email);
        const isSelf = row.id === currentUserId;
        return (
          <>
            {row.active === true ? (
              <>
                <MenuItem
                  shortcut={MENU_ITEM_SHORTCUTS.edit}
                  onClick={() =>
                    navigate(
                      `${path.to.employeeAccount(row.id!)}?${params.toString()}`
                    )
                  }
                >
                  <MenuIcon icon={<LuPencil />} />
                  <Trans>Edit Permissions</Trans>
                </MenuItem>
                {/* A hint only: the row has no operator flag or type, so the
                    synthetic email stands in; resetConsoleOperatorPin decides.
                    Scrap approvers sign with the same PIN. */}
                {(settings.consoleEnabled || scrapApproverPins) &&
                  permissions.has(Permissions.Users.Operators.Edit) &&
                  (permissions.has(nonOperatorPinResetPermission) ||
                    isConsoleOperatorEmail(row.email)) && (
                    <MenuItem
                      onClick={() =>
                        navigate(
                          `${path.to.operatorResetPin(row.id!)}?${params.toString()}`
                        )
                      }
                    >
                      <MenuIcon icon={<LuShield />} />
                      <Trans>Set Console PIN</Trans>
                    </MenuItem>
                  )}
                <MenuItem
                  onClick={() =>
                    navigate(
                      `${path.to.employeeResetMfa(row.id!)}?${params.toString()}`
                    )
                  }
                >
                  <MenuIcon icon={<LuShieldOff />} />
                  <Trans>Reset Two-Factor Auth</Trans>
                </MenuItem>
                {!isSelf && (
                  <MenuItem
                    onClick={(e) => {
                      setBulkAllMatching(null);
                      setSelectedUserIds([row.id!]);
                      deactivateEmployeeModal.onOpen();
                    }}
                    destructive
                  >
                    <MenuIcon icon={<LuBan />} />
                    <Trans>Deactivate Account</Trans>
                  </MenuItem>
                )}
              </>
            ) : (
              <>
                <MenuItem
                  disabled={!permissions.has(Permissions.Users.Accounts.Create)}
                  onClick={() => {
                    setBulkAllMatching(null);
                    setSelectedUserIds([row.id!]);
                    resendInviteModal.onOpen();
                  }}
                >
                  <MenuIcon icon={<LuMailCheck />} />
                  {hasUnrevokedInvite ? (
                    <Trans>Resend Invite</Trans>
                  ) : (
                    <Trans>Send Invite</Trans>
                  )}
                </MenuItem>
                {hasUnrevokedInvite &&
                  permissions.has(Permissions.Users.Accounts.Full) && (
                    <MenuItem
                      onClick={() => {
                        setSelectedUserIds([row.id!]);
                        revokeInviteModal.onOpen();
                      }}
                      destructive
                    >
                      <MenuIcon icon={<LuBan />} />
                      <Trans>Revoke Invite</Trans>
                    </MenuItem>
                  )}
              </>
            )}
          </>
        );
      },
      [
        currentUserId,
        deactivateEmployeeModal,
        navigate,
        params,
        permissions,
        resendInviteModal,
        revokeInviteModal,
        scrapApproverPins,
        settings.consoleEnabled,
        unrevokedInviteSet
      ]
    );

    return (
      <>
        <Table<(typeof data)[number]>
          count={count}
          columns={columns}
          data={data}
          infinite={infinite}
          defaultColumnVisibility={defaultColumnVisibility}
          primaryAction={
            permissions.has(Permissions.Users.Accounts.Create) && (
              <New label={t`Account`} to={`new?${params.toString()}`} />
            )
          }
          renderActions={renderActions}
          renderContextMenu={renderContextMenu}
          title={t`Employee Accounts`}
          withSelectableRows={canEdit}
        />
        <BulkEditPermissionsForm
          userIds={selectedUserIds}
          isOpen={bulkEditDrawer.isOpen}
          allMatching={bulkAllMatching}
          allMatchingFetcher={allMatchingFetcher}
          onClose={bulkEditDrawer.onClose}
        />
        <DeactivateUsersModal
          userIds={selectedUserIds}
          isOpen={deactivateEmployeeModal.isOpen}
          allMatching={bulkAllMatching}
          allMatchingFetcher={allMatchingFetcher}
          onClose={deactivateEmployeeModal.onClose}
        />
        <ResendInviteModal
          userIds={selectedUserIds}
          isOpen={resendInviteModal.isOpen}
          allMatching={bulkAllMatching}
          allMatchingFetcher={allMatchingFetcher}
          onClose={resendInviteModal.onClose}
        />
        <RevokeInviteModal
          userIds={selectedUserIds}
          isOpen={revokeInviteModal.isOpen}
          onClose={revokeInviteModal.onClose}
        />
      </>
    );
  }
);

EmployeesTable.displayName = "EmployeeTable";

export default EmployeesTable;
