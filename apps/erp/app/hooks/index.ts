// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { usePrinting } from "@carbon/printing/ui";
import {
  useIdle,
  useOptimisticLocation,
  useRouteData,
  useUrlParams
} from "@carbon/react";
import { useAfterFirstPaint } from "./useAfterFirstPaint";
import {
  CompanySettingsProvider,
  useCompanySettings
} from "./useCompanySettings";
import { useCompanyTimeZone, useCompanyToday } from "./useCompanyTimeZone";
import {
  CurrenciesProvider,
  useCurrencies,
  useCurrencyDecimals,
  useCurrencyDecimalsLookup
} from "./useCurrencies";
import { useBaseCurrency, useCurrencyFormatter } from "./useCurrencyFormatter";
import { useDateFormatter } from "./useDateFormatter";
import { useDrawerItem, useLinkedDrawerItem } from "./useDrawerItem";
import { useFileUpload } from "./useFileUpload";
import { useFlags } from "./useFlags";
import { useGooglePlaces } from "./useGooglePlaces";
import { useHighlightFlash } from "./useHighlightFlash";
import { useImageUpload } from "./useImageUpload";
import { useModelUpload } from "./useModelUpload";
import { useAllModules, useModules, useSettingsModule } from "./useModules";
import { useMovingCellRef } from "./useMovingCellRef";
import { useMrpScheduleDescription } from "./useMrpScheduleDescription";
import { useNextItemId } from "./useNextItemId";
import { useNotifications } from "./useNotifications";
import { useOnboarding } from "./useOnboarding";
import { useOwnEdits } from "./useOwnEdits";
import { usePercentFormatter } from "./usePercentFormatter";
import { usePermissions } from "./usePermissions";
import { usePlanGate } from "./usePlanGate";
import { useQuantityFormatter } from "./useQuantityFormatter";
import { useRealtime } from "./useRealtime";
import {
  useRecentlyViewed,
  useRecordRecentlyViewed
} from "./useRecentlyViewed";
import { useSaveQueue } from "./useSaveQueue";
import { useScrollPosition } from "./useScrollPosition";
import { useScrollToHash } from "./useScrollToHash";
import { useSettings } from "./useSettings";
import { useSupplierApprovalRequired } from "./useSupplierApprovalRequired";
import { useTrainingPanel } from "./useTrainingPanel";
import { useUser } from "./useUser";

export {
  CompanySettingsProvider,
  CurrenciesProvider,
  useAfterFirstPaint,
  useAllModules,
  useCompanySettings,
  useCompanyTimeZone,
  useCompanyToday,
  useCurrencies,
  useCurrencyDecimals,
  useCurrencyDecimalsLookup,
  useBaseCurrency,
  useCurrencyFormatter,
  useDateFormatter,
  useDrawerItem,
  useFileUpload,
  useFlags,
  useGooglePlaces,
  useHighlightFlash,
  useIdle,
  useImageUpload,
  useLinkedDrawerItem,
  useModelUpload,
  useModules,
  useMovingCellRef,
  useMrpScheduleDescription,
  useNextItemId,
  useNotifications,
  useOnboarding,
  useOptimisticLocation,
  usePercentFormatter,
  usePermissions,
  usePlanGate,
  usePrinting,
  useQuantityFormatter,
  useRealtime,
  useRecentlyViewed,
  useRecordRecentlyViewed,
  useRouteData,
  useScrollPosition,
  useScrollToHash,
  useSettings,
  useSettingsModule,
  useOwnEdits,
  useSaveQueue,
  useSupplierApprovalRequired,
  useTrainingPanel,
  useUrlParams,
  useUser
};
