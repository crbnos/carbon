// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";

import {
  Avatar,
  Button,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  useShortcutKeys
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { RefObject } from "react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuCheck,
  LuLoader,
  LuLogOut,
  LuPower,
  LuMonitorOff,
  LuSearch,
  LuX
} from "react-icons/lu";
import { Form, useNavigation } from "react-router";
import { useConsolePinAction } from "#/hooks/useConsolePinAction";
import {
  type ConsoleToggleRefusal,
  forgetTerminal,
  leaveAfterPinIn
} from "#/services/console-toggle";
import { DISMISS_PIN_OVERLAY_SHORTCUT } from "#/shortcuts";
import { usePeople } from "#/stores";
import { beginConsolePinChange } from "#/utils/console-pin-activity";
import { path } from "#/utils/path";
import { ConsoleToggleRefusalText } from "./UserNav";

const RECENT_KEY_PREFIX = "console-recent-";
const MAX_RECENT = 5;

function getRecentOperators(companyId: string): string[] {
  try {
    const raw = localStorage.getItem(`${RECENT_KEY_PREFIX}${companyId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function addRecentOperator(companyId: string, userId: string) {
  try {
    const recent = getRecentOperators(companyId).filter((id) => id !== userId);
    recent.unshift(userId);
    localStorage.setItem(
      `${RECENT_KEY_PREFIX}${companyId}`,
      JSON.stringify(recent.slice(0, MAX_RECENT))
    );
  } catch {
    // localStorage not available
  }
}

type Person = { id: string; name: string; avatarUrl: string | null };

// While the overlay is up, everything outside it is inert: Tab stays inside
// the dialog and assistive tech reads only the dialog (`aria-modal` alone
// does neither reliably). Every sibling along the path to <body> is marked,
// and only the ones this marked are released. Barcode scans still arrive:
// the keyboard wedge listens on `window`, which inert does not affect.
function useInertOutside(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const marked: Element[] = [];
    let node = ref.current;
    while (node && node !== document.body) {
      const parent: HTMLElement | null = node.parentElement;
      if (!parent) break;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === node || sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        marked.push(sibling);
      }
      node = parent;
    }
    return () => {
      for (const element of marked) element.removeAttribute("inert");
    };
  }, [ref]);
}

export function PinInOverlay({
  companyId,
  locationEmployeeIds,
  sessionUserId,
  hasPinnedUser = false,
  dismissable = false,
  onDismiss
}: {
  companyId: string;
  locationEmployeeIds: string[];
  sessionUserId?: string;
  hasPinnedUser?: boolean;
  dismissable?: boolean;
  onDismiss?: () => void;
}) {
  const { t } = useLingui();
  const [people] = usePeople();
  const [search, setSearch] = useState("");
  const [selectedPerson, setSelectedPerson] = useState<Person | null>(null);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const navigation = useNavigation();
  // The PIN pad is the station account's, for "Exit console mode".
  const [leaving, setLeaving] = useState(false);
  const [leaveRefusal, setLeaveRefusal] = useState<ConsoleToggleRefusal | null>(
    null
  );
  // Leaving is two posts: the station's pin-in, then console.toggle. One pause
  // spans both, so other tabs reload once, when it is over; `leavePending`
  // keeps the picker disabled in the moment between them.
  const leaveHoldRef = useRef<(() => void) | null>(null);
  const [leavePending, setLeavePending] = useState(false);
  const beginLeave = useCallback(() => {
    leaveHoldRef.current ??= beginConsolePinChange();
    setLeavePending(true);
  }, []);
  const endLeave = useCallback(() => {
    leaveHoldRef.current?.();
    leaveHoldRef.current = null;
    setLeavePending(false);
  }, []);
  useEffect(() => endLeave, [endLeave]);
  const pinLabelId = useId();
  const pinErrorId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  useInertOutside(overlayRef);

  const { action: exitFetcher, submit: submitExitAction } = useConsolePinAction(
    {
      // On success console mode is off and the shell drops the picker. A
      // refusal leaves the station pinned in, which the shell shows.
      onSuccess: (result) => {
        endLeave();
        if (result.refusal) setLeaveRefusal(result.refusal);
      },
      onError: (result) => {
        endLeave();
        if (result.error) setPinError(result.error);
      }
    }
  );

  // Leaves as the station account, now pinned in as itself: the only caller
  // console.toggle lets leave.
  const leaveConsoleMode = () => {
    const formData = new FormData();
    formData.append("consoleMode", "false");
    submitExitAction(formData, path.to.consoleToggle);
  };

  const { action: pinInFetcher, submit: submitPinInAction } =
    useConsolePinAction({
      onSuccess: (result) => {
        if (!result.success) {
          endLeave();
        } else if (leaveHoldRef.current) {
          leaveConsoleMode();
        } else {
          onDismiss?.();
        }
      },
      onError: (result) => {
        endLeave();
        if (result.error) setPinError(result.error);
        setPin("");
      }
    });
  const { action: pinOutFetcher, submit: submitPinOutAction } =
    useConsolePinAction();

  const recentIds = useMemo(() => getRecentOperators(companyId), [companyId]);
  const isPinning =
    pinInFetcher.state !== "idle" ||
    exitFetcher.state !== "idle" ||
    leavePending;
  const changingPin = isPinning || pinOutFetcher.state !== "idle";

  useShortcutKeys({
    shortcut: DISMISS_PIN_OVERLAY_SHORTCUT,
    action: () => onDismiss?.(),
    disabled: !dismissable || changingPin
  });

  const submitPinIn = useCallback(
    (person: Person, pinValue: string, thenLeave: boolean) => {
      const formData = new FormData();
      // The server looks up name and avatar itself; only the id is trusted.
      formData.append("userId", person.id);
      if (pinValue) formData.append("pin", pinValue);
      if (thenLeave) {
        beginLeave();
        formData.append(leaveAfterPinIn.name, leaveAfterPinIn.value);
      } else {
        addRecentOperator(companyId, person.id);
      }
      submitPinInAction(formData, path.to.consolePinIn);
    },
    [companyId, submitPinInAction, beginLeave]
  );

  const stationUser = useMemo(
    () => (sessionUserId ? people.find((p) => p.id === sessionUserId) : null),
    [people, sessionUserId]
  );

  // A named variable, not `selectedPerson.name`: Lingui ids a member expression `{0}`.
  const stationName = selectedPerson?.name ?? "";

  const selectPerson = (person: Person | null) => {
    setSelectedPerson(person);
    setLeaving(false);
    setPin("");
    setPinError(null);
    setLeaveRefusal(null);
  };

  // Leaving hands the browser to the station account, so only that account may
  // leave (`console.toggle`): the station's PIN pins it in as itself, then it
  // leaves. Without this a terminal with no one else to pin in is stuck here.
  const exitConsoleMode = () => {
    if (!sessionUserId) return;
    selectPerson(
      stationUser ?? {
        id: sessionUserId,
        name: t`the station account`,
        avatarUrl: null
      }
    );
    setLeaving(true);
  };

  const operatorList = useMemo(() => {
    const query = search.toLowerCase().trim();
    let list = sessionUserId
      ? people.filter((p) => p.id !== sessionUserId)
      : people;
    if (locationEmployeeIds.length > 0) {
      list = list.filter((p) => locationEmployeeIds.includes(p.id));
    }
    const filtered = query
      ? list.filter((p) => p.name.toLowerCase().includes(query))
      : list;

    const sorted = [...filtered].sort((a, b) => {
      const aRecent = recentIds.indexOf(a.id);
      const bRecent = recentIds.indexOf(b.id);
      if (aRecent !== -1 && bRecent !== -1) return aRecent - bRecent;
      if (aRecent !== -1) return -1;
      if (bRecent !== -1) return 1;
      return a.name.localeCompare(b.name);
    });

    // When searching, return flat list. When browsing, split into groups.
    if (query) {
      return { recent: [] as Person[], others: sorted, all: sorted };
    }
    const recent = sorted.filter((p) => recentIds.includes(p.id));
    const others = sorted.filter((p) => !recentIds.includes(p.id));
    return { recent, others, all: sorted };
  }, [people, search, recentIds, locationEmployeeIds, sessionUserId]);

  const handlePinComplete = useCallback(
    (value: string) => {
      if (selectedPerson && value.length === 4) {
        submitPinIn(selectedPerson, value, leaving);
        // Don't dismiss here — wait for fetcher to complete
      }
    },
    [selectedPerson, submitPinIn, leaving]
  );

  const handleBackdropClick = useCallback(() => {
    if (dismissable && !changingPin) onDismiss?.();
  }, [dismissable, changingPin, onDismiss]);

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- backdrop click-to-dismiss; Escape and the labelled close button do the same
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm"
      onClick={handleBackdropClick}
    >
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- stops clicks inside the dialog from reaching the dismissing backdrop */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t`Operator`}
        // Radix's open-dialog marker: `hasOpenDialog()` reads it, so page
        // shortcuts (Space = Start/Pause) stay quiet under the overlay.
        data-state="open"
        className="w-full max-w-sm mx-4 rounded-lg border bg-card shadow-lg overflow-hidden relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close button — top right, outside the search bar */}
        {dismissable && (
          <button
            type="button"
            onClick={onDismiss}
            disabled={changingPin}
            aria-label={t`Close`}
            className="absolute top-2.5 right-2.5 z-10 rounded-md p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <LuX className="h-4 w-4" aria-hidden />
          </button>
        )}

        {/* While a pin-in, pin-out or exit is in flight, nothing else can be
            started: a pin-in racing an exit would set a pin-in cookie after
            console mode is already off. */}
        <fieldset disabled={changingPin} className="m-0 min-w-0 border-0 p-0">
          {/* Search */}
          <div className="flex items-center gap-3 border-b px-4 py-3">
            <LuSearch className="h-4 w-4 text-muted-foreground shrink-0" />
            <input
              type="text"
              autoFocus
              placeholder={t`Search operators...`}
              aria-label={t`Search operators`}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                selectPerson(null);
              }}
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground pr-8"
            />
          </div>

          {/* Operator list */}
          <div className="max-h-[240px] overflow-y-auto">
            {operatorList.all.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                {search ? (
                  <Trans>No results</Trans>
                ) : (
                  <Trans>No operators</Trans>
                )}
              </div>
            ) : (
              <div className="py-1">
                {operatorList.recent.length > 0 && (
                  <>
                    <p className="px-4 pt-1.5 pb-1 text-[0.625rem] font-medium uppercase tracking-wider text-muted-foreground">
                      <Trans>Recent</Trans>
                    </p>
                    {operatorList.recent.map((person) => (
                      <OperatorRow
                        key={person.id}
                        person={person}
                        isSelected={selectedPerson?.id === person.id}
                        onSelect={(p) =>
                          selectPerson(
                            selectedPerson?.id === p.id && !leaving ? null : p
                          )
                        }
                      />
                    ))}
                    {operatorList.others.length > 0 && (
                      <div className="mx-4 my-1 border-t" />
                    )}
                  </>
                )}
                {operatorList.others.map((person) => (
                  <OperatorRow
                    key={person.id}
                    person={person}
                    isSelected={selectedPerson?.id === person.id}
                    onSelect={(p) =>
                      selectPerson(
                        selectedPerson?.id === p.id && !leaving ? null : p
                      )
                    }
                  />
                ))}
              </div>
            )}
          </div>

          {/* Station user option — for exiting console mode */}
          {stationUser && !search && (
            <div className="border-t">
              <p className="px-4 pt-1.5 pb-1 text-[0.625rem] font-medium uppercase tracking-wider text-muted-foreground">
                <Trans>Station User</Trans>
              </p>
              <OperatorRow
                person={stationUser}
                isSelected={!leaving && selectedPerson?.id === stationUser.id}
                onSelect={(p) =>
                  selectPerson(
                    selectedPerson?.id === p.id && !leaving ? null : p
                  )
                }
              />
            </div>
          )}

          {/* PIN input — below station user, above footer */}
          {selectedPerson && (
            <div className="border-t px-4 py-3">
              <div className="flex flex-col items-center gap-2">
                <p id={pinLabelId} className="text-xs text-muted-foreground">
                  {leaving ? (
                    <Trans>
                      Enter the PIN for {stationName} to exit console mode
                    </Trans>
                  ) : (
                    <Trans>Enter PIN for {selectedPerson.name}</Trans>
                  )}
                </p>
                <div className="flex items-center gap-3">
                  <InputOTP
                    maxLength={4}
                    value={pin}
                    onChange={(value) => {
                      setPin(value);
                      setPinError(null);
                      setLeaveRefusal(null);
                    }}
                    onComplete={handlePinComplete}
                    disabled={changingPin}
                    autoFocus
                    // One name for both PINs; the line above says whose.
                    aria-label={t`PIN`}
                    aria-invalid={pinError || leaveRefusal ? true : undefined}
                    aria-describedby={
                      pinError || leaveRefusal
                        ? `${pinLabelId} ${pinErrorId}`
                        : pinLabelId
                    }
                    containerClassName="[&_[data-slot=input-otp-slot]]:text-[0rem]"
                  >
                    <InputOTPGroup>
                      <InputOTPSlot
                        index={0}
                        className={
                          pin[0] ? "before:content-['●'] before:text-sm" : ""
                        }
                      />
                      <InputOTPSlot
                        index={1}
                        className={
                          pin[1] ? "before:content-['●'] before:text-sm" : ""
                        }
                      />
                      <InputOTPSlot
                        index={2}
                        className={
                          pin[2] ? "before:content-['●'] before:text-sm" : ""
                        }
                      />
                      <InputOTPSlot
                        index={3}
                        className={
                          pin[3] ? "before:content-['●'] before:text-sm" : ""
                        }
                      />
                    </InputOTPGroup>
                  </InputOTP>
                  {isPinning && (
                    <LuLoader className="h-4 w-4 animate-spin text-muted-foreground" />
                  )}
                </div>
                {(pinError || leaveRefusal) && (
                  <p
                    id={pinErrorId}
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {leaveRefusal ? (
                      <ConsoleToggleRefusalText refusal={leaveRefusal} />
                    ) : (
                      pinError
                    )}
                  </p>
                )}
              </div>
            </div>
          )}
        </fieldset>

        <div className="flex flex-col gap-1 border-t px-3 py-2.5">
          {hasPinnedUser && (
            <Button
              variant="ghost"
              size="md"
              className="w-full text-destructive hover:text-destructive"
              disabled={changingPin}
              onClick={() => {
                submitPinOutAction(null, path.to.consolePinOut);
              }}
            >
              <LuLogOut className="mr-2 h-4 w-4" aria-hidden />
              <Trans>Pin Out</Trans>
            </Button>
          )}
          <Button
            variant="ghost"
            size="md"
            className="w-full text-muted-foreground"
            disabled={changingPin || !sessionUserId}
            onClick={exitConsoleMode}
          >
            <LuMonitorOff className="mr-2 h-4 w-4" aria-hidden />
            <Trans>Exit console mode</Trans>
          </Button>
          {/* Ends the station's session and forgets the terminal: the way out
              for a station with no PIN to exit by. */}
          <Form method="post" action={path.to.logout} className="w-full">
            <input
              type="hidden"
              name={forgetTerminal.name}
              value={forgetTerminal.value}
            />
            <Button
              type="submit"
              variant="ghost"
              size="md"
              className="w-full text-muted-foreground"
              disabled={changingPin}
              isLoading={navigation.formAction === path.to.logout}
            >
              <LuPower className="mr-2 h-4 w-4" aria-hidden />
              <Trans>Sign out of this terminal</Trans>
            </Button>
          </Form>
        </div>
      </div>
    </div>
  );
}

function OperatorRow({
  person,
  isSelected,
  onSelect
}: {
  person: Person;
  isSelected: boolean;
  onSelect: (person: Person) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(person)}
      className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
        isSelected ? "bg-primary/5" : "hover:bg-muted/50"
      }`}
    >
      <Avatar
        size="xs"
        name={person.name}
        src={person.avatarUrl ?? undefined}
      />
      <span className="text-sm flex-1 truncate">{person.name}</span>
      {isSelected && <LuCheck className="h-3.5 w-3.5 text-primary shrink-0" />}
    </button>
  );
}
