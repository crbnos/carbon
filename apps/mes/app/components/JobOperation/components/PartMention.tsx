// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { materialForItem } from "@carbon/shop-floor";
import {
  MentionCard,
  MentionCardActions,
  MentionCardFigures,
  MentionCardHint,
  MentionCardLoading,
  MentionCardNote,
  type MentionTarget
} from "@carbon/shop-floor/ui";
import { Trans } from "@lingui/react/macro";
import { Suspense } from "react";
import { Await } from "react-router";
import { MethodItemTypeIcon } from "#/components/Icons";
import type { JobMaterial } from "#/services/types";
import { useItems } from "#/stores";
import { canScrapParts, issueOf } from "#/utils/jobMaterial";
import { getPrivateUrl } from "#/utils/path";
import type { PresetItem } from "./NeedMaterialModal";

type PartMentionProps = {
  target: MentionTarget;
  operationId: string;
  materials: Promise<{ materials: JobMaterial[] }>;
  onIssue: (material: JobMaterial) => void;
  onScrap: (material: JobMaterial) => void;
  /** Ask the floor for the part, whether or not the job lists it. */
  onRequest: (item: PresetItem) => void;
  /** The operator may not issue or scrap here. */
  disabled?: boolean;
};

/**
 * The card a part mention opens in a work instruction or a step: the part
 * from the items list the app already holds, and, when it is a material of
 * this job, how much the job needs and has issued, with Issue and Scrap.
 */
export function PartMention(props: PartMentionProps) {
  // The card shows at once; the job's figures fill in when the materials
  // arrive (they usually already have).
  return (
    <Suspense fallback={<PartCard {...props} material={undefined} />}>
      <Await resolve={props.materials}>
        {(resolved) => (
          <PartCard
            {...props}
            material={materialForItem(
              resolved.materials,
              props.target.itemId,
              props.operationId
            )}
          />
        )}
      </Await>
    </Suspense>
  );
}

type CardMaterial = JobMaterial | null | undefined;

function PartCard({
  target,
  material,
  onIssue,
  onScrap,
  onRequest,
  disabled
}: PartMentionProps & {
  /** Undefined while the job's materials load; null when not one of them. */
  material: CardMaterial;
}) {
  const [items] = useItems();
  const item = items.find((i) => i.id === target.itemId);
  const name = item?.name || target.label || "";
  const run = (action: (material: JobMaterial) => void) => () => {
    if (!material) return;
    target.close();
    action(material);
  };

  return (
    <MentionCard
      name={name}
      number={item?.readableIdWithRevision}
      type={item?.type}
      tracking={trackingOf(material)}
      imageUrl={item?.thumbnailPath ? getPrivateUrl(item.thumbnailPath) : null}
      fallbackIcon={
        <MethodItemTypeIcon
          type={item?.type ?? "Part"}
          className="size-16 text-muted-foreground/40"
        />
      }
    >
      <PartFigures material={material} />
      {target.mode === "peek" ? (
        material && (
          <MentionCardHint>
            <Trans>Click to issue or scrap</Trans>
          </MentionCardHint>
        )
      ) : (
        <MentionCardActions
          issue={material ? issueOf(material) : null}
          canScrap={material ? canScrapParts(material) : false}
          disabled={disabled}
          onIssue={run(onIssue)}
          onScrap={run(onScrap)}
          onRequest={() => {
            target.close();
            onRequest({ id: target.itemId, name });
          }}
        />
      )}
    </MentionCard>
  );
}

function trackingOf(material: CardMaterial) {
  if (material?.requiresSerialTracking) return "Serial";
  if (material?.requiresBatchTracking) return "Batch";
  return null;
}

function PartFigures({ material }: { material: CardMaterial }) {
  if (material === undefined) return <MentionCardLoading />;
  if (material === null) {
    return (
      <MentionCardNote>
        <Trans>Not a material on this job.</Trans>
      </MentionCardNote>
    );
  }
  return (
    <MentionCardFigures
      required={material.estimatedQuantity ?? material.quantity ?? 0}
      issued={material.quantityIssued ?? 0}
      unit={material.unitOfMeasureCode}
      bin={material.storageUnitName}
    />
  );
}
