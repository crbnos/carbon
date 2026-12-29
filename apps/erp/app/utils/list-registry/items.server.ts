// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { anyOf, ITEM_PAGES, Permissions } from "@carbon/database/access";
import {
  CHANGE_NOTICE_REQUIRED_ACTIONS_PAGING,
  CHANGE_NOTICE_TYPES_PAGING,
  CHANGE_NOTICES_PAGING,
  CONSUMABLES_PAGING,
  getChangeNoticeRequiredActions,
  getChangeNotices,
  getChangeNoticeTypes,
  getConsumables,
  getItemPostingGroups,
  getMaterialDimensions,
  getMaterialFinishes,
  getMaterialForms,
  getMaterialGrades,
  getMaterialSubstances,
  getMaterials,
  getMaterialTypes,
  getMethodMaterials,
  getMethodOperations,
  getParts,
  getServices,
  getTools,
  getUnitOfMeasures,
  ITEM_POSTING_GROUPS_PAGING,
  MATERIAL_DIMENSIONS_PAGING,
  MATERIAL_FINISHES_PAGING,
  MATERIAL_FORMS_PAGING,
  MATERIAL_GRADES_PAGING,
  MATERIAL_SUBSTANCES_PAGING,
  MATERIAL_TYPES_PAGING,
  MATERIALS_PAGING,
  METHOD_MATERIALS_PAGING,
  METHOD_OPERATIONS_PAGING,
  PARTS_PAGING,
  SERVICES_PAGING,
  TOOLS_PAGING,
  UNIT_OF_MEASURES_PAGING
} from "~/modules/items/items.service";
import {
  ITEM_LIST_EXPORT_VALUES,
  MATERIAL_LIST_EXPORT_VALUES,
  PART_LIST_EXPORT_VALUES
} from "~/modules/items/ui/item-list-export";
import { getCompanySettings } from "~/modules/settings/settings.service";
import type { ListExportValues } from "./export-values";
import type { ListDefinition } from "./index.server";
import { searchList } from "./index.server";

/** An item list with the export values and names its columns show. A
 *  helper, not `searchList`'s own options: the shared values would set the
 *  list's row type. */
function withItemExport<TRow extends Record<string, unknown>>(
  list: ListDefinition<TRow>,
  exportValues: ListExportValues<NoInfer<TRow>>
): ListDefinition<TRow> {
  return {
    ...list,
    exportNames: {
      itemPostingGroupId: "itemPostingGroup",
      suppliers: "supplier"
    },
    exportValues
  };
}

export const partsList = withItemExport(
  searchList({
    key: "parts",
    gate: Permissions.Parts.Parts.View,
    paging: PARTS_PAGING,
    service: getParts,
    params: { supplierId: "supplierId" }
  }),
  PART_LIST_EXPORT_VALUES
);

export const materialsList = withItemExport(
  searchList({
    key: "materials",
    gate: Permissions.Parts.Materials.View,
    paging: MATERIALS_PAGING,
    service: getMaterials,
    params: { supplierId: "supplierId" }
  }),
  MATERIAL_LIST_EXPORT_VALUES
);

export const toolsList = withItemExport(
  searchList({
    key: "tools",
    gate: Permissions.Parts.Tools.View,
    paging: TOOLS_PAGING,
    service: getTools,
    params: { supplierId: "supplierId" }
  }),
  ITEM_LIST_EXPORT_VALUES
);

export const consumablesList = withItemExport(
  searchList({
    key: "consumables",
    gate: Permissions.Parts.Consumables.View,
    paging: CONSUMABLES_PAGING,
    service: getConsumables,
    params: { supplierId: "supplierId" }
  }),
  ITEM_LIST_EXPORT_VALUES
);

export const servicesList = withItemExport(
  searchList({
    key: "services",
    gate: Permissions.Parts.Services.View,
    paging: SERVICES_PAGING,
    service: getServices,
    params: { supplierId: "supplierId", group: "group" }
  }),
  ITEM_LIST_EXPORT_VALUES
);

export const changeNoticesList = searchList({
  key: "change-notices",
  gate: Permissions.Parts.ChangeNotices.View,
  paging: CHANGE_NOTICES_PAGING,
  service: getChangeNotices,
  exportNames: { itemIds: "item" }
});

export const changeNoticeRequiredActionsList = searchList({
  key: "change-notice-actions",
  gate: Permissions.Parts.ChangeNoticeActions.View,
  paging: CHANGE_NOTICE_REQUIRED_ACTIONS_PAGING,
  service: getChangeNoticeRequiredActions
});

export const changeNoticeTypesList = searchList({
  key: "change-notice-types",
  gate: Permissions.Parts.ChangeNoticeTypes.View,
  paging: CHANGE_NOTICE_TYPES_PAGING,
  service: getChangeNoticeTypes
});

export const materialDimensionsList = {
  key: "material-dimensions",
  gate: Permissions.Parts.Dimensions.View,
  ...MATERIAL_DIMENSIONS_PAGING,
  // The list shows the dimensions of the company's unit system only.
  query: async (
    client,
    companyId,
    { params, limit, cursor, exactCount, sorts, filters }
  ) => {
    const settings = await getCompanySettings(client, companyId);
    return getMaterialDimensions(client, companyId, {
      search: params.get("search"),
      isMetric: settings?.data?.useMetric ?? false,
      limit,
      cursor,
      exactCount,
      sorts,
      filters
    });
  }
} satisfies ListDefinition;

export const materialFinishesList = searchList({
  key: "material-finishes",
  gate: Permissions.Parts.Finishes.View,
  paging: MATERIAL_FINISHES_PAGING,
  service: getMaterialFinishes
});

export const materialFormsList = searchList({
  key: "material-forms",
  gate: Permissions.Parts.Shapes.View,
  paging: MATERIAL_FORMS_PAGING,
  service: getMaterialForms
});

export const materialGradesList = searchList({
  key: "material-grades",
  gate: Permissions.Parts.Grades.View,
  paging: MATERIAL_GRADES_PAGING,
  service: getMaterialGrades
});

export const itemPostingGroupsList = searchList({
  key: "item-posting-groups",
  gate: Permissions.Parts.ItemGroups.View,
  paging: ITEM_POSTING_GROUPS_PAGING,
  service: getItemPostingGroups
});

export const materialSubstancesList = searchList({
  key: "material-substances",
  gate: Permissions.Parts.Substances.View,
  paging: MATERIAL_SUBSTANCES_PAGING,
  service: getMaterialSubstances
});

export const materialTypesList = searchList({
  key: "material-types",
  gate: Permissions.Parts.Types.View,
  paging: MATERIAL_TYPES_PAGING,
  service: getMaterialTypes
});

export const unitOfMeasuresList = searchList({
  key: "units-of-measure",
  gate: Permissions.Parts.Units.View,
  paging: UNIT_OF_MEASURES_PAGING,
  read: getUnitOfMeasures
});

export const methodMaterialsList = searchList({
  key: "method-materials",
  gate: anyOf(ITEM_PAGES, "View"),
  paging: METHOD_MATERIALS_PAGING,
  service: getMethodMaterials,
  // The column's key is its dot-path accessor; the export reads `row[key]`.
  exportValues: { "item.name": (row) => row.item?.name ?? null }
});

export const methodOperationsList = searchList({
  key: "method-operations",
  gate: anyOf(ITEM_PAGES, "View"),
  paging: METHOD_OPERATIONS_PAGING,
  service: getMethodOperations
});

export const itemsLists: Record<string, ListDefinition> = {
  [partsList.key]: partsList,
  [materialsList.key]: materialsList,
  [toolsList.key]: toolsList,
  [consumablesList.key]: consumablesList,
  [servicesList.key]: servicesList,
  [changeNoticesList.key]: changeNoticesList,
  [changeNoticeRequiredActionsList.key]: changeNoticeRequiredActionsList,
  [changeNoticeTypesList.key]: changeNoticeTypesList,
  [materialDimensionsList.key]: materialDimensionsList,
  [materialFinishesList.key]: materialFinishesList,
  [materialFormsList.key]: materialFormsList,
  [materialGradesList.key]: materialGradesList,
  [itemPostingGroupsList.key]: itemPostingGroupsList,
  [materialSubstancesList.key]: materialSubstancesList,
  [materialTypesList.key]: materialTypesList,
  [unitOfMeasuresList.key]: unitOfMeasuresList,
  [methodMaterialsList.key]: methodMaterialsList,
  [methodOperationsList.key]: methodOperationsList
};
