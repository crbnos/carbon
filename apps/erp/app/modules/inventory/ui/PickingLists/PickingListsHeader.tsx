// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Button,
  Combobox,
  HStack,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
  Switch,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuClipboardList, LuPackagePlus, LuSettings2 } from "react-icons/lu";
import { Form, Link, useNavigation } from "react-router";
import { SearchFilter } from "~/components";
import { useLocations } from "~/components/Form/Location";
import { usePermissions } from "~/hooks";
import { path } from "~/utils/path";
import type { PickingDisplaySettings } from "./PickingItemCard";

const cardSettings: { key: keyof PickingDisplaySettings; label: string }[] = [
  { key: "showStatus", label: "Status" },
  { key: "showDueDate", label: "Due Date" },
  { key: "showDuration", label: "Duration" },
  { key: "showProgress", label: "Progress" },
  { key: "showCustomer", label: "Customer" },
  { key: "showSalesOrder", label: "Sales Order" },
  { key: "showDescription", label: "Description" },
  { key: "showQuantity", label: "Quantity" },
  { key: "showThumbnail", label: "Thumbnail" }
];

type PickingListsHeaderProps = {
  locationId: string;
  displaySettings?: PickingDisplaySettings;
  onDisplaySettingChange?: (
    key: keyof PickingDisplaySettings,
    value: boolean
  ) => void;
  selectedJobOperationIds?: string[];
};

export function PickingListsHeader({
  locationId,
  displaySettings,
  onDisplaySettingChange,
  selectedJobOperationIds = []
}: PickingListsHeaderProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const navigation = useNavigation();
  const locations = useLocations();

  return (
    <HStack className="px-4 py-2 justify-between bg-card border-b border-border w-full max-md:[&_:is(button,a)]:h-11 max-md:[&_:is(button,a)]:min-w-11">
      <HStack>
        <Button variant="secondary" leftIcon={<LuClipboardList />} asChild>
          <Link to={path.to.pickingListsTable}>
            <Trans>View Lists</Trans>
          </Link>
        </Button>
        <SearchFilter param="search" size="sm" placeholder={t`Search`} />
      </HStack>

      <HStack>
        {selectedJobOperationIds.length > 0 && (
          <Form method="post" action={path.to.newPickingList}>
            <input type="hidden" name="locationId" value={locationId} />
            {selectedJobOperationIds.map((id) => (
              <input key={id} type="hidden" name="jobOperationIds" value={id} />
            ))}
            <Button
              type="submit"
              leftIcon={<LuPackagePlus />}
              isDisabled={
                !permissions.has(Permissions.Inventory.PickingLists.Create)
              }
              isLoading={navigation.formAction === path.to.newPickingList}
            >
              <Trans>Generate Picking List</Trans>{" "}
              {selectedJobOperationIds.length}
            </Button>
          </Form>
        )}

        <Popover>
          <PopoverTrigger asChild>
            <IconButton
              aria-label={t`Settings`}
              icon={<LuSettings2 />}
              variant="secondary"
              className="border-dashed border-border"
            />
          </PopoverTrigger>
          <PopoverContent className="w-64" align="end">
            <VStack spacing={3}>
              <span className="text-xs font-medium text-muted-foreground">
                <Trans>Location</Trans>
              </span>
              <div className="w-full">
                <Combobox
                  aria-label={t`Location`}
                  asButton
                  size="sm"
                  value={locationId}
                  options={locations}
                  onChange={(selected) => {
                    // hard refresh because initialValues update has no effect otherwise
                    window.location.href = `${path.to.pickingSchedule}?location=${selected}`;
                  }}
                />
              </div>

              {displaySettings && onDisplaySettingChange && (
                <>
                  <Separator />
                  <span className="text-xs font-medium text-muted-foreground">
                    <Trans>Cards</Trans>
                  </span>
                  <VStack>
                    {cardSettings.map(({ key, label }) => (
                      <Switch
                        key={key}
                        variant="small"
                        label={label}
                        checked={displaySettings[key]}
                        onCheckedChange={(checked) =>
                          onDisplaySettingChange(key, checked)
                        }
                      />
                    ))}
                  </VStack>
                </>
              )}
            </VStack>
          </PopoverContent>
        </Popover>
      </HStack>
    </HStack>
  );
}
