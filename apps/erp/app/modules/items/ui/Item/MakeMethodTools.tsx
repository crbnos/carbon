// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  Menubar,
  MenubarItem,
  PrefetchLink
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { Fragment } from "react";
import { LuCheck, LuChevronDown, LuGitFork } from "react-icons/lu";
import { Link, useParams } from "react-router";
import { createPortalSlot } from "~/components/Layout/Mobile/slots";
import { RecordAction } from "~/components/Layout/RecordHeader";
import type { MethodChangeSize } from "~/modules/items/items.utils";
import type { MakeMethod as MakeMethodRow } from "~/modules/items/types";
import { ChangeSizeBadge } from "~/modules/items/ui/MethodEditor/ChangeSizeBadge";
import { getPathToItemMethodVersion } from "~/modules/items/ui/Methods/utils";
import type { ItemType } from "~/modules/shared/types";
import { getLinkToItemDetails } from "./ItemForm";
import MakeMethodVersionStatus from "./MakeMethodVersionStatus";
import { releasesFirstVersion } from "./method-release";
import { useMethodVersions, VersionName } from "./MethodVersionActions";

/** A version, and for a Draft what making it Active would release (`getMakeMethods`). */
type MakeMethod = MakeMethodRow & {
  nextRelease?: { versionLabel: string; changeSize: MethodChangeSize } | null;
};

type MakeMethodToolsProps = {
  itemId: string;
  type: ItemType;
  makeMethods: MakeMethod[];
  currentMethodId?: string;
  /**
   * Phones: show the version control where the page places
   * `methodVersionSlot.Target` (above Bill of Process) instead of in the
   * tools row.
   */
  versionInSlot?: boolean;
};

/** Phones: where a page shows the method version control (see versionInSlot). */
export const methodVersionSlot = createPortalSlot();

/**
 * The item page's method row: which version the page shows. The Method
 * card's Edit method is the page's one way into the method editor, where the
 * version actions (new, duplicate, release, roll out, change notice) live.
 */
const MakeMethodTools = ({
  itemId,
  makeMethods,
  type,
  currentMethodId,
  versionInSlot = false
}: MakeMethodToolsProps) => {
  const params = useParams();
  const { methodId, makeMethodId } = params;
  const activeMethodId = currentMethodId ?? makeMethodId ?? methodId;
  const itemLink = type && itemId ? getLinkToItemDetails(type, itemId) : null;
  const { current, nameOf, releasePending, newestFirst } = useMethodVersions({
    itemId,
    makeMethods,
    currentMethodId: activeMethodId
  });
  if (!current) return null;
  const firstVersion = releasesFirstVersion(makeMethods);

  const versionMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" rightIcon={<LuChevronDown />}>
          <div className="flex items-center gap-2">
            <VersionName name={nameOf(current)} />
            <MakeMethodVersionStatus status={current.status} />
          </div>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {newestFirst.map((makeMethod) => (
          <DropdownMenuItem key={makeMethod.id} asChild>
            <Link
              to={getPathToItemMethodVersion(type, itemId, makeMethod.id)}
              className="flex items-center justify-between gap-4"
            >
              <div className="flex items-center gap-2">
                <LuCheck
                  className={cn(makeMethod.id !== current.id && "opacity-0")}
                />
                <span>{nameOf(makeMethod)}</span>
                {makeMethod.nextRelease && (
                  <ChangeSizeBadge
                    size={makeMethod.nextRelease.changeSize}
                    firstVersion={firstVersion}
                  />
                )}
                {releasePending.has(makeMethod.id) && (
                  <Badge variant="yellow">
                    <Trans>Release requested</Trans>
                  </Badge>
                )}
              </div>
              <MakeMethodVersionStatus
                status={makeMethod.status}
                isActive={
                  makeMethod.status === "Active" || makeMethods.length === 1
                }
              />
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <Fragment key={itemId}>
      {versionInSlot ? (
        <methodVersionSlot.Fill>{versionMenu}</methodVersionSlot.Fill>
      ) : null}
      <Menubar className={cn(versionInSlot && "max-md:hidden")}>
        <HStack className="w-full justify-between">
          <HStack spacing={0} className="md:min-w-0 md:flex-wrap">
            {itemLink && (
              <RecordAction slot="overflow">
                <MenubarItem
                  className="rounded-md"
                  leftIcon={<LuGitFork />}
                  asChild
                >
                  <PrefetchLink to={itemLink}>
                    <Trans>Item Master</Trans>
                  </PrefetchLink>
                </MenubarItem>
              </RecordAction>
            )}
          </HStack>

          {versionInSlot ? (
            <div className="max-md:hidden">{versionMenu}</div>
          ) : (
            versionMenu
          )}
        </HStack>
      </Menubar>
    </Fragment>
  );
};

export default MakeMethodTools;
