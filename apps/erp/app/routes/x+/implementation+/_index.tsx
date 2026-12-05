// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import {
  buildPageBoard,
  buildPageCatalogue,
  catalogueByItem,
  checkMemberPage,
  computePrioritySet,
  FEATURE_CARDS,
  groupHubPeople,
  type HubPagePerson,
  type HubPeopleGroups,
  type HubPersonStatus,
  type ImplementationFileRow,
  type MemberPage,
  memberPageValidator,
  PAGE_CARD_KIND_LABEL,
  PRIORITY_CARD,
  PRIORITY_FEATURES,
  pageDraftPrompt,
  pageFilePath,
  pageOverdue,
  pageProgress,
  prioritySetHolder,
  prioritySetMarkdown,
  priorityStateFromFields,
  resolveMemberPage,
  starterMemberPage
} from "@carbon/implementation-hub";
import {
  getImplementationFiles,
  getImplementationMembers
} from "@carbon/implementation-hub/server";
import {
  MemberPageEmpty,
  MemberPageView,
  PageBoard,
  type PageEditor,
  type PageFiles,
  ProgressPill,
  toFormFields,
  useCheckMap,
  useFieldMap,
  useHub
} from "@carbon/implementation-hub/ui";
import { getLogger } from "@carbon/logger";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandTrigger,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
  toast,
  useDisclosure,
  useRouteData
} from "@carbon/react";
import { isInternalEmail } from "@carbon/utils/const";
import { getLocalTimeZone, today } from "@internationalized/date";
import type { MessageDescriptor } from "@lingui/core";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  LuCheck,
  LuCopy,
  LuDownload,
  LuEye,
  LuEyeOff,
  LuFileText,
  LuFileUp,
  LuKanban,
  LuRocket,
  LuTrash2,
  LuTriangleAlert
} from "react-icons/lu";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useFetcher, useLoaderData, useSearchParams } from "react-router";
import { FileDropzone } from "~/components";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { useFileUpload, useUser } from "~/hooks";
import {
  setImplementationPreview,
  useImplementationPreview
} from "~/hooks/useImplementationPreview";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";

const logger = getLogger("erp", "implementation");

/**
 * Implementation Hub 2.0 is one page per person, defined by Carbon staff in a
 * page file. A person sees their own page, or an empty page until one is
 * loaded.
 * Carbon staff see anyone in the company, with or without a page, and load,
 * export and remove pages.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, userId, email } = await authorize(request);
  const isInternal = isInternalEmail(email);

  // Staff see everyone's status. A pending invite is only readable with
  // elevated access (invites have no read policy, so the employees view
  // reports an invited person as Inactive to the signed-in client), so the
  // people are read the way the Employees screen reads them.
  const peopleClient = isInternal
    ? (await authorize(request, {}, { bypassRls: true })).client
    : null;

  // Staff see every page's files; a person, those on their own page.
  const [members, employees, files] = await Promise.all([
    getImplementationMembers(client, companyId),
    peopleClient
      ? peopleClient
          .from("employees")
          .select("id, name, firstName, email, status")
          .eq("companyId", companyId)
      : null,
    getImplementationFiles(client, {
      companyId,
      memberId: isInternal ? undefined : userId
    })
  ]);
  if (files.error) {
    logger.error("Failed to load the files on Implementation Hub pages", {
      companyId,
      error: files.error
    });
  }
  if (employees?.error) {
    logger.error(
      "Failed to load the people for the Implementation Hub staff bar",
      {
        companyId,
        error: employees.error
      }
    );
  }

  const rows = (members.data ?? []).filter(
    (member) => isInternal || member.userId === userId
  );
  const people: HubPagePerson[] = (employees?.data ?? []).flatMap((person) =>
    person.id
      ? [
          {
            id: person.id,
            name: person.name ?? "",
            firstName: person.firstName ?? null,
            email: person.email ?? null,
            status:
              person.status === "Active" || person.status === "Invited"
                ? person.status
                : "Inactive"
          }
        ]
      : []
  );

  return {
    members: rows,
    people,
    files: (files.data ?? []) as ImplementationFileRow[],
    isInternal,
    userId
  };
}

export default function GetStartedRoute() {
  const { t } = useLingui();
  const { members, people, files, isInternal, userId } =
    useLoaderData<typeof loader>();
  const { company } = useUser();
  const [livePeople] = usePeople();
  const hubState = useRouteData<{
    implementationHub2: boolean;
    enrolled: boolean;
    flagOn: boolean;
  }>(path.to.implementation);
  const [params, setParams] = useSearchParams();
  // The load modal and the page file it opened with. The text stays after it
  // closes, so the modal keeps its content while it animates out.
  const loadModal = useDisclosure();
  const [loadText, setLoadText] = useState("");
  const openLoad = (text: string) => {
    setLoadText(text);
    loadModal.onOpen();
  };

  const nameOf = useMemo(() => {
    const names = new Map(livePeople.map((person) => [person.id, person.name]));
    for (const person of people) {
      if (person.name) names.set(person.id, person.name);
    }
    return (id: string) => names.get(id);
  }, [livePeople, people]);

  // Staff pick from everyone in the company, and anyone with a page who has
  // since left it; everyone else sees their own page.
  const groups = useMemo(() => {
    const known = new Set(people.map((person) => person.id));
    const leavers = members
      .filter((member) => !known.has(member.userId))
      .map((member) => ({
        id: member.userId,
        name: nameOf(member.userId) ?? t`Unknown person`,
        email: null,
        status: "Inactive" as const
      }));
    return groupHubPeople(
      [...people, ...leavers],
      members.map((member) => member.userId)
    );
  }, [people, members, nameOf, t]);
  const everyone = useMemo(
    () => [...groups.carbon, ...groups.configured, ...groups.unconfigured],
    [groups]
  );

  // Staff see where each page stands in the picker, so late work is found
  // without opening every page.
  const rows = useHub((s) => s.rows);
  const states = useCheckMap();
  const todayIso = today(getLocalTimeZone()).toString();
  const standings = useMemo(() => {
    const standing = new Map<string, PageStanding>();
    if (!isInternal) return standing;
    const items = catalogueByItem(buildPageCatalogue(rows));
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    for (const member of members) {
      const parsed = memberPageValidator.safeParse(member.page);
      if (!parsed.success) continue;
      const sections = resolveMemberPage(parsed.data, items, member.userId);
      standing.set(member.userId, {
        ...pageProgress(sections, states, rowsById),
        overdue: pageOverdue(sections, states, rowsById, todayIso)
      });
    }
    return standing;
  }, [isInternal, members, rows, states, todayIso]);

  // Staff can see every page's cards on one board instead of one page.
  const previewing = useImplementationPreview();
  const boardView = isInternal && !previewing && params.get("view") === "board";
  const board = useMemo(() => {
    if (!boardView) return null;
    const items = catalogueByItem(buildPageCatalogue(rows));
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const pages = members.flatMap((member) => {
      const parsed = memberPageValidator.safeParse(member.page);
      return parsed.success
        ? [
            {
              userId: member.userId,
              sections: resolveMemberPage(parsed.data, items, member.userId)
            }
          ]
        : [];
    });
    const now = today(getLocalTimeZone());
    return buildPageBoard(
      pages,
      states,
      rowsById,
      now.toString(),
      now.add({ days: 14 }).toString()
    );
  }, [boardView, members, rows, states]);

  const requested = params.get("as");
  const selectedId = isInternal
    ? (everyone.find((person) => person.id === requested)?.id ??
      groups.configured[0]?.id ??
      groups.carbon.find((person) => person.hasPage)?.id ??
      null)
    : userId;
  const selected = everyone.find((person) => person.id === selectedId);
  const member = members.find((m) => m.userId === selectedId);
  const parsed = member ? memberPageValidator.safeParse(member.page) : null;
  const page = parsed?.success ? parsed.data : null;

  // Staff edit the page in place. Each edit saves the whole page on a fetcher
  // of its own, so a tick on the shared state fetcher never cancels it, and a
  // newer save carries every earlier edit. Until a save settles the page shows
  // the edits; then it shows what the server kept.
  const pageFetcher = useFetcher<{ success: boolean; message?: string }>();
  const [draft, setDraft] = useState<{
    memberId: string;
    page: MemberPage;
  } | null>(null);
  const shownPage =
    pageFetcher.state !== "idle" && draft && draft.memberId === selectedId
      ? draft.page
      : page;
  const pageResult = pageFetcher.data;
  useEffect(() => {
    if (pageResult && !pageResult.success && pageResult.message) {
      toast.error(pageResult.message);
    }
  }, [pageResult]);
  const submitPage = pageFetcher.submit;
  const editor = useMemo<PageEditor | undefined>(() => {
    if (!isInternal || !selectedId) return undefined;
    const submit = (fields: Record<string, string>) =>
      submitPage(fields, {
        method: "post",
        action: path.to.implementationState
      });
    return {
      save: (next) => {
        setDraft({ memberId: selectedId, page: next });
        submit(
          toFormFields({ intent: "setMemberPage", page: JSON.stringify(next) })
        );
      },
      addItem: (collection, payload, next, target) => {
        setDraft({ memberId: selectedId, page: next });
        submit(
          toFormFields({
            intent: "addRow",
            collection,
            payload,
            place: { page: next, target }
          })
        );
      }
    };
  }, [isInternal, selectedId, submitPage]);

  // The page's files. A file is stored in the company's bucket first, then
  // recorded on its card in one write per upload, on a fetcher of its own so
  // a tick on the shared state fetcher never cancels it.
  const fileFetcher = useFetcher<{ success: boolean; message?: string }>();
  const fileResult = fileFetcher.data;
  useEffect(() => {
    if (fileResult && !fileResult.success && fileResult.message) {
      toast.error(fileResult.message);
    }
  }, [fileResult]);
  const submitFiles = fileFetcher.submit;
  const { upload: uploadFiles, isUploading } = useFileUpload();
  const [uploadingCard, setUploadingCard] = useState<string | null>(null);
  const pageFiles = useMemo<PageFiles | undefined>(() => {
    if (!selectedId) return undefined;
    const submit = (fields: Record<string, string>) =>
      submitFiles(fields, {
        method: "post",
        action: path.to.implementationState
      });
    return {
      files: files.filter((file) => file.userId === selectedId),
      uploading: isUploading ? uploadingCard : null,
      href: (file) => path.to.file.previewFile(`private/${file.path}`),
      upload: async (cardId, chosen) => {
        setUploadingCard(cardId);
        const folder = nanoid();
        const stored: { path: string; name: string; size: number }[] = [];
        await uploadFiles(chosen, {
          getPath: (file) =>
            pageFilePath(company.id, selectedId, folder, file.name),
          onSuccess: (file, storedPath) => {
            stored.push({ path: storedPath, name: file.name, size: file.size });
          }
        });
        if (stored.length) {
          submit(
            toFormFields({
              intent: "attachFile",
              memberId: selectedId,
              cardId,
              files: stored
            })
          );
        }
      },
      remove: (file) =>
        submit(toFormFields({ intent: "removeFile", fileId: file.id }))
    };
  }, [
    selectedId,
    files,
    isUploading,
    uploadingCard,
    uploadFiles,
    submitFiles,
    company.id
  ]);

  const select = (id: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("as", id);
        next.delete("view");
        return next;
      },
      { replace: true }
    );
  const toggleBoard = () =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (boardView) next.delete("view");
        else next.set("view", "board");
        return next;
      },
      { replace: true }
    );

  return (
    <div className="relative z-10 h-full overflow-y-auto">
      <div className="flex flex-col gap-8 p-4 sm:p-8">
        {isInternal ? (
          <StaffBar
            groups={groups}
            standings={standings}
            selectedId={selectedId}
            hasPage={member !== undefined}
            page={member?.page}
            onSelect={select}
            onLoad={() => openLoad("")}
            boardView={boardView}
            onToggleBoard={toggleBoard}
          />
        ) : null}
        {isInternal && hubState?.implementationHub2 === false ? (
          <NotOnImplementationHub2Notice
            reason={
              !hubState.flagOn
                ? "flag"
                : !hubState.enrolled
                  ? "enrolment"
                  : "version"
            }
          />
        ) : null}
        {board ? (
          <PageBoard
            board={board}
            nameOf={(id) => nameOf(id) ?? t`Unknown person`}
            onOpen={select}
          />
        ) : shownPage && selectedId ? (
          <MemberPageView
            page={shownPage}
            memberId={selectedId}
            memberName={nameOf(selectedId)}
            editor={editor}
            files={pageFiles}
          />
        ) : member && isInternal ? (
          <p className="w-full max-w-xl mx-auto py-24 text-center text-sm text-muted-foreground">
            <Trans>
              This page no longer matches the page format. Export it, fix it and
              load it again.
            </Trans>
          </p>
        ) : isInternal && selected ? (
          <NoPage
            name={selected.name}
            status={selected.status}
            onSetUp={
              selected.email
                ? () =>
                    openLoad(
                      JSON.stringify(
                        starterMemberPage(
                          selected.email ?? "",
                          t`Before go-live`,
                          // One person is assigned the priority set.
                          prioritySetHolder(members) === null
                        ),
                        null,
                        2
                      )
                    )
                : undefined
            }
          />
        ) : isInternal ? (
          <p className="w-full max-w-xl mx-auto py-24 text-center text-sm text-muted-foreground">
            <Trans>Choose a person to see their page, or to set one up.</Trans>
          </p>
        ) : (
          <MemberPageEmpty />
        )}
        {loadModal.openCount > 0 ? (
          <LoadPageModal
            key={loadModal.openCount}
            open={loadModal.isOpen}
            initialText={loadText}
            person={selected}
            people={everyone}
            mayHoldPriorityCard={
              prioritySetHolder(members, selected?.id) === null
            }
            onClose={loadModal.onClose}
            onLoaded={(memberId) => {
              loadModal.onClose();
              select(memberId);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

// Carbon staff only, on a company not on Implementation Hub 2.0: the page
// edits in full, but the server refuses every write Implementation Hub 1.0
// also reads. It names the step still missing: the flag, enrolment or the
// version switch. An unenrolled company is enrolled from here in one click.
function NotOnImplementationHub2Notice({
  reason
}: {
  reason: "flag" | "enrolment" | "version";
}) {
  // A failed enrolment is toasted by `useAction`; success reloads the page.
  const enrollFetcher = useAction();
  return (
    <Alert variant="warning">
      <LuTriangleAlert />
      <AlertTitle>
        {reason === "flag" ? (
          <Trans>Implementation Hub 2.0 is off for this company</Trans>
        ) : reason === "enrolment" ? (
          <Trans>This company is not enrolled</Trans>
        ) : (
          <Trans>This company uses Implementation Hub 1.0</Trans>
        )}
      </AlertTitle>
      <AlertDescription>
        {reason === "flag" ? (
          <Trans>
            Pages and the priority set save here. Ticks, answers and company
            items save once the company is in the implementation-hub-2 flag and
            on Implementation Hub 2.0.
          </Trans>
        ) : reason === "enrolment" ? (
          <Trans>
            Its people do not see the Implementation Hub yet. Pages and the
            priority set save here. Enroll it to save ticks, answers and company
            items, and to show its people their pages.
          </Trans>
        ) : (
          <Trans>
            Pages and the priority set save here. Ticks, answers and company
            items save once the company is switched to Implementation Hub 2.0.
          </Trans>
        )}
        <div className="mt-2">
          {reason === "enrolment" ? (
            <enrollFetcher.Form
              method="post"
              action={path.to.implementationEnroll}
            >
              <input
                type="hidden"
                name="redirectTo"
                value={path.to.implementation}
              />
              <Button
                type="submit"
                size="sm"
                rightIcon={<LuRocket />}
                isLoading={enrollFetcher.state !== "idle"}
                isDisabled={enrollFetcher.state !== "idle"}
              >
                <Trans>Enroll on Implementation Hub 2.0</Trans>
              </Button>
            </enrollFetcher.Form>
          ) : (
            <Button asChild size="sm" variant="secondary">
              <Link to={path.to.implementationSettings}>
                <Trans>Open Settings</Trans>
              </Link>
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}

// Carbon staff only: a person without a page, what they see, and the way to
// give them one. Anyone in the company can be given a page: an invited
// person's waits for their first sign-in, an inactive person's for an invite.
function NoPage({
  name,
  status,
  onSetUp
}: {
  name: string;
  status: HubPersonStatus;
  onSetUp?: () => void;
}) {
  return (
    <div className="w-full max-w-xl mx-auto py-24 flex flex-col items-center gap-3 text-center">
      <h2 className="text-base font-semibold">
        <Trans>{name} has no page yet</Trans>
      </h2>
      <p className="text-sm text-muted-foreground text-pretty">
        {status === "Invited" ? (
          <Trans>
            They have not accepted their invite yet. A page loaded now is
            waiting for them when they first sign in.
          </Trans>
        ) : status === "Inactive" ? (
          <Trans>
            They are inactive in this company. A page loaded now is waiting for
            them if they are invited again.
          </Trans>
        ) : (
          <Trans>
            Until one is loaded, they see an empty page that asks them to
            contact their Carbon admin.
          </Trans>
        )}
      </p>
      {onSetUp ? (
        <Button leftIcon={<LuFileUp />} onClick={onSetUp}>
          <Trans>Set up page</Trans>
        </Button>
      ) : null}
    </div>
  );
}

// Where a person's page stands: cards done over the cards that can be, and the
// open ones past their due date.
type PageStanding = { done: number; total: number; overdue: number };

// Carbon staff only: whose page to see, in three groups, with where each page
// stands. Choosing someone without a page shows the way to set one up.
function PersonPicker({
  groups,
  standings,
  selectedId,
  onSelect
}: {
  groups: HubPeopleGroups;
  standings: Map<string, PageStanding>;
  selectedId: string | null;
  onSelect: (userId: string) => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const sections: {
    key: string;
    heading: string;
    people: (HubPagePerson & { hasPage?: boolean })[];
  }[] = [
    { key: "carbon", heading: t`Carbon users`, people: groups.carbon },
    {
      key: "configured",
      heading: t`Configured users`,
      people: groups.configured
    },
    {
      key: "unconfigured",
      heading: t`Unconfigured users`,
      people: groups.unconfigured
    }
  ];
  const selected = sections
    .flatMap((section) => section.people)
    .find((person) => person.id === selectedId);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <CommandTrigger
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label={t`Viewing as`}
          className="w-56"
        >
          {selected ? (
            // A div, not a span: the trigger clamps its span children to one
            // line, which would undo this flex row and its gap.
            <div className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left">
              <span
                className={cn(
                  "min-w-0 truncate",
                  selected.status === "Inactive" && "text-muted-foreground"
                )}
              >
                {selected.name}
              </span>
              <PersonStatus status={selected.status} />
            </div>
          ) : (
            <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">
              <Trans>Choose a person</Trans>
            </span>
          )}
        </CommandTrigger>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 p-0">
        <Command>
          <CommandInput placeholder={t`Search people`} />
          <CommandList>
            <CommandEmpty>
              <Trans>No one found.</Trans>
            </CommandEmpty>
            {sections.map((section) =>
              section.people.length ? (
                <CommandGroup key={section.key} heading={section.heading}>
                  {section.people.map((person) => (
                    <CommandItem
                      key={person.id}
                      value={`${person.name} ${person.email ?? ""} ${person.id}`}
                      onSelect={() => {
                        onSelect(person.id);
                        setOpen(false);
                      }}
                    >
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span
                            className={cn(
                              "truncate",
                              person.status === "Inactive" &&
                                "text-muted-foreground"
                            )}
                          >
                            {person.name}
                          </span>
                          <PersonStatus status={person.status} />
                        </span>
                        {person.email ? (
                          <span className="truncate text-xs text-muted-foreground">
                            {person.email}
                          </span>
                        ) : null}
                      </span>
                      <PageStandingTags
                        standing={standings.get(person.id)}
                        hasPage={person.hasPage}
                      />
                      <LuCheck
                        className={cn(
                          "ml-2 size-4 shrink-0",
                          person.id === selectedId ? "opacity-100" : "opacity-0"
                        )}
                      />
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// Carbon staff only, beside a name: the page's overdue cards and its progress.
// A Carbon user's page with nothing to tick says only that it is configured.
function PageStandingTags({
  standing,
  hasPage
}: {
  standing?: PageStanding;
  hasPage?: boolean;
}) {
  const { t } = useLingui();
  if (!standing?.total) {
    return hasPage ? (
      <span className="shrink-0 text-xs text-muted-foreground">
        <Trans>Configured</Trans>
      </span>
    ) : null;
  }
  const { done, total, overdue } = standing;
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {overdue > 0 ? (
        <Badge variant="red" className="font-normal">
          <Plural value={overdue} one="# overdue" other="# overdue" />
        </Badge>
      ) : null}
      <ProgressPill done={done} total={total} label={t`done`} />
    </span>
  );
}

// A quiet marker beside a name for anyone not active: invited and waiting, or
// inactive (deactivated, or their invite was revoked). Active people get none.
function PersonStatus({ status }: { status: HubPersonStatus }) {
  if (status === "Active") return null;
  return (
    <span className="shrink-0 text-xs text-muted-foreground">
      {status === "Invited" ? <Trans>Invited</Trans> : <Trans>Inactive</Trans>}
    </span>
  );
}

// Carbon staff only: whose page this is, and the page file actions.
function StaffBar({
  groups,
  standings,
  selectedId,
  hasPage,
  page,
  onSelect,
  onLoad,
  boardView,
  onToggleBoard
}: {
  groups: HubPeopleGroups;
  standings: Map<string, PageStanding>;
  selectedId: string | null;
  hasPage: boolean;
  page: unknown;
  onSelect: (userId: string) => void;
  onLoad: () => void;
  boardView: boolean;
  onToggleBoard: () => void;
}) {
  const { t, i18n } = useLingui();
  const removeDisclosure = useDisclosure();
  // The confirmation closes itself only once its delete settles, but it is
  // gone by then (the page is), so it would open again with the next page
  // loaded for this person. Close it when the page goes or the person changes.
  const closeRemove = removeDisclosure.onClose;
  useEffect(() => {
    if (!hasPage) closeRemove();
  }, [hasPage, closeRemove]);
  useEffect(() => {
    if (selectedId) closeRemove();
  }, [selectedId, closeRemove]);
  const rows = useHub((s) => s.rows);
  const previewing = useImplementationPreview();
  const selected = [
    ...groups.carbon,
    ...groups.configured,
    ...groups.unconfigured
  ].find((person) => person.id === selectedId);
  const selectedName = selected?.name ?? t`this person`;
  const firstName = selected?.firstName?.trim();

  const label = (value: unknown) =>
    value === undefined
      ? undefined
      : typeof value === "string"
        ? value
        : i18n._(value as Parameters<typeof i18n._>[0]);

  const exportPage = () => {
    if (!page) return;
    const user =
      typeof page === "object" && page && "user" in page
        ? String((page as { user: unknown }).user)
        : "page";
    download(`${user.split("@")[0]}-implementation-page.json`, page);
  };

  // Every catalogue card a page can place, with its key. Template text is in the
  // viewer's language; the keys are what a page file uses.
  const exportCatalogue = () =>
    download(
      "implementation-page-catalogue.json",
      buildPageCatalogue(rows).map((entry) => ({
        item: entry.item,
        kind: entry.kind,
        title: label(entry.title),
        group: label(entry.group),
        detail: label(entry.detail)
      }))
    );

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2">
      <span className="text-xs font-medium text-muted-foreground">
        <Trans>Carbon staff · Viewing as</Trans>
      </span>
      <PersonPicker
        groups={groups}
        standings={standings}
        selectedId={selectedId}
        onSelect={onSelect}
      />
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={boardView ? "primary" : "secondary"}
          leftIcon={boardView ? <LuFileText /> : <LuKanban />}
          onClick={onToggleBoard}
        >
          {boardView ? <Trans>Show page</Trans> : <Trans>Board</Trans>}
        </Button>
        <Button
          size="sm"
          variant={previewing ? "primary" : "secondary"}
          leftIcon={previewing ? <LuEyeOff /> : <LuEye />}
          onClick={() => setImplementationPreview(!previewing)}
        >
          {previewing ? (
            <Trans>Exit preview</Trans>
          ) : firstName ? (
            <Trans>Preview as {firstName}</Trans>
          ) : (
            <Trans>Preview as user</Trans>
          )}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          leftIcon={<LuFileUp />}
          onClick={onLoad}
        >
          <Trans>Load page file</Trans>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          leftIcon={<LuDownload />}
          isDisabled={!page}
          onClick={exportPage}
        >
          <Trans>Export page</Trans>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          leftIcon={<LuDownload />}
          onClick={exportCatalogue}
        >
          <Trans>Catalogue</Trans>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          leftIcon={<LuTrash2 />}
          isDisabled={!hasPage}
          onClick={removeDisclosure.onOpen}
        >
          <Trans>Remove page</Trans>
        </Button>
      </div>
      {selectedId ? (
        <ConfirmDelete
          isOpen={removeDisclosure.isOpen && hasPage}
          action={path.to.implementationState}
          name={selectedName}
          title={t`Remove ${selectedName}'s page`}
          text={t`They will see an empty page until a new page is loaded. Ticks on catalogue cards stay; ticks on custom cards come back if the same page is loaded again.`}
          deleteText={t`Remove`}
          fields={{ intent: "deleteMemberPage", userId: selectedId }}
          onCancel={removeDisclosure.onClose}
          onSubmit={removeDisclosure.onClose}
        />
      ) : null}
    </div>
  );
}

// Paste or choose a page file, or edit the starter page for someone without
// one. It is checked here first, so most problems show before anything is
// sent; the server checks it again, with the person.
function LoadPageModal({
  open,
  initialText,
  person,
  people,
  mayHoldPriorityCard,
  onClose,
  onLoaded
}: {
  open: boolean;
  initialText: string;
  // The person on screen, and everyone the file could name.
  person: HubPagePerson | undefined;
  people: HubPagePerson[];
  // Nobody else's page has the priority set's questionnaire card.
  mayHoldPriorityCard: boolean;
  onClose: () => void;
  onLoaded: (memberId: string) => void;
}) {
  const { t, i18n } = useLingui();
  const { company } = useUser();
  const fieldMap = useFieldMap();
  const fetcher = useFetcher<{
    success: boolean;
    message?: string;
    memberId?: string;
  }>();
  const rows = useHub((s) => s.rows);
  const items = useMemo(
    () => catalogueByItem(buildPageCatalogue(rows)),
    [rows]
  );
  const [text, setText] = useState(initialText);
  const [problems, setProblems] = useState<string[]>([]);

  const result = fetcher.state === "idle" ? fetcher.data : undefined;
  // The modal stays mounted after it closes and `onLoaded` is new on every
  // render, so a load is handed on once: again on each render, its navigation
  // would revalidate the page without end.
  const handedOn = useRef<typeof result>(undefined);
  useEffect(() => {
    if (!result?.success || !result.memberId || handedOn.current === result)
      return;
    handedOn.current = result;
    onLoaded(result.memberId);
  }, [result, onLoaded]);
  const serverProblems =
    result && !result.success && result.message
      ? result.message.split("\n")
      : [];
  const shown = problems.length ? problems : serverProblems;

  // The file goes to the person it names, who may not be the one on screen.
  const fileUser = pageFileUser(text);
  const viewing = person?.name;
  const otherPerson =
    fileUser && person?.email && fileUser !== person.email.toLowerCase()
      ? people.find((p) => p.email?.toLowerCase() === fileUser)?.name ||
        fileUser
      : null;

  // The prompt for an assistant to draft this person's page: the person, the
  // page format, the company's priority set and every card the page can use.
  const copyPrompt = () => {
    if (!person?.email) return;
    const label = (message: MessageDescriptor) => i18n._(message);
    const read = (value: string | MessageDescriptor | undefined) =>
      value === undefined || typeof value === "string" ? value : label(value);
    const state = priorityStateFromFields(fieldMap);
    const set = computePrioritySet(state);
    const features = PRIORITY_FEATURES.flatMap((feature) => {
      const category = set.category[feature.key];
      return category === 0 || category === 1
        ? [{ key: feature.key, name: label(feature.name), category }]
        : [];
    });
    const todayIso = today(getLocalTimeZone()).toString();
    const prompt = pageDraftPrompt({
      person: { name: person.name, email: person.email },
      today: todayIso,
      catalogue: buildPageCatalogue(rows).map((entry) => ({
        item: entry.item,
        type: label(PAGE_CARD_KIND_LABEL[entry.kind]),
        group: read(entry.group),
        title: read(entry.title) ?? entry.item
      })),
      features,
      prioritySet: features.length
        ? prioritySetMarkdown(state, set, {
            company: company.name,
            date: todayIso,
            answeredBy: t`questionnaire`,
            label,
            personName: (id) => people.find((p) => p.id === id)?.name
          })
        : null,
      mayHoldPriorityCard,
      priorityCard: PRIORITY_CARD.item,
      featureCards: FEATURE_CARDS
    });
    navigator.clipboard
      ?.writeText(prompt)
      .then(() => toast.success(t`Copied the prompt`))
      .catch(() => toast.error(t`Could not copy the prompt`));
  };

  const submit = () => {
    const checked = checkMemberPage(text, items);
    setProblems(checked.problems);
    if (!checked.page) return;
    fetcher.submit(
      toFormFields({
        intent: "setMemberPage",
        page: JSON.stringify(checked.page)
      }),
      { method: "post", action: path.to.implementationState }
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ModalContent size="large">
        <ModalHeader>
          <ModalTitle>
            <Trans>Load a page file</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>
              One person's page as JSON. It replaces any page they already have.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <div className="flex flex-col gap-3">
            {person?.email ? (
              <div className="flex flex-col gap-2 rounded-md border bg-muted/40 px-3 py-3">
                <p className="text-sm font-medium">
                  <Trans>Draft {person.name}'s page with Claude</Trans>
                </p>
                <ol className="flex list-decimal flex-col gap-1 pl-5 text-xs text-muted-foreground text-pretty">
                  <li>
                    <Trans>
                      Copy the prompt. It holds {person.name}, the page format,
                      the company's priority set and every card a page can use.
                    </Trans>
                  </li>
                  <li>
                    <Trans>
                      Paste it into Claude, add what you know about{" "}
                      {person.name}'s role, and send it.
                    </Trans>
                  </li>
                  <li>
                    <Trans>
                      Paste Claude's answer below and load it. Anything wrong is
                      listed before it saves.
                    </Trans>
                  </li>
                </ol>
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    leftIcon={<LuCopy />}
                    onClick={copyPrompt}
                  >
                    <Trans>Copy prompt</Trans>
                  </Button>
                </div>
              </div>
            ) : null}
            <FileDropzone
              accept={JSON_FILE}
              multiple={false}
              className="p-4"
              onDrop={async ([file]) => {
                if (!file) return;
                setText(await file.text());
                setProblems([]);
              }}
            />
            <Textarea
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setProblems([]);
              }}
              rows={16}
              className="font-mono text-xs"
              placeholder={t`Paste the page file here`}
              aria-label={t`Page file contents`}
            />
            {otherPerson ? (
              <Alert variant="warning">
                <LuTriangleAlert />
                <AlertDescription>
                  <Trans>
                    This file is for {otherPerson}, not {viewing}. Loading it
                    replaces any page they already have.
                  </Trans>
                </AlertDescription>
              </Alert>
            ) : null}
            {shown.length ? (
              <ul className="flex flex-col gap-1 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {shown.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            isDisabled={!text.trim() || fetcher.state !== "idle"}
            isLoading={fetcher.state !== "idle"}
            onClick={submit}
          >
            <Trans>Load</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

// Page files are JSON.
const JSON_FILE = { "application/json": [".json"] };

// Whose page a page file is, read loosely so a file with other problems still
// says it.
function pageFileUser(text: string): string | null {
  try {
    const user = (JSON.parse(text) as { user?: unknown } | null)?.user;
    return typeof user === "string" ? user.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

function download(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
