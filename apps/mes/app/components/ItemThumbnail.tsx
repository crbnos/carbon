// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { cva } from "class-variance-authority";
import { useState } from "react";
import { LuBlocks } from "react-icons/lu";
import { getPrivateUrl } from "#/utils/path";
import { MethodItemTypeIcon } from "./Icons";

interface ItemThumbnailProps {
  thumbnailPath?: string | null;
  size?: "sm" | "md" | "lg" | "xl" | "preview";
  type?: "Part" | "Material" | "Tool" | "Service" | "Consumable" | "Fixture";
  onClick?: () => void;
  /** Accessible text. Defaults to empty (decorative — the item's name sits
   * beside the thumbnail) unless the thumbnail is clickable. */
  alt?: string;
}

const itemVariants = cva(
  "bg-gradient-to-bl from-muted to-muted/40 rounded-lg",
  {
    variants: {
      size: {
        sm: "w-7 h-7",
        md: "w-9 h-9",
        lg: "w-11 h-11",
        xl: "w-16 h-16",
        preview: "w-48 h-48 object-contain"
      },
      withPadding: {
        true: "",
        false: "p-0"
      }
    },
    compoundVariants: [
      {
        withPadding: true,
        size: "sm",
        class: "p-1"
      },
      {
        withPadding: true,
        size: "md",
        class: "p-1.5"
      },
      {
        withPadding: true,
        size: "lg",
        class: "p-2"
      },
      {
        withPadding: true,
        size: "xl",
        class: "p-2.5"
      },
      {
        withPadding: true,
        size: "preview",
        class: "p-12"
      }
    ],
    defaultVariants: {
      size: "md",
      withPadding: true
    }
  }
);

const iconVariants = cva("text-[#AAAAAA] dark:text-[#444]", {
  variants: {
    size: {
      sm: "w-5 h-5",
      md: "w-6 h-6",
      lg: "w-7 h-7",
      xl: "w-11 h-11",
      preview: "w-24 h-24"
    }
  },
  defaultVariants: {
    size: "md"
  }
});

const ItemThumbnail = ({
  thumbnailPath,
  type,
  size = "md",
  onClick,
  alt
}: ItemThumbnailProps) => {
  const { t } = useLingui();
  // Keyed by path, not a bare boolean — a virtualized row reused for another
  // item would otherwise stay stuck on the fallback.
  const [failedPath, setFailedPath] = useState<string | null>(null);

  return thumbnailPath && failedPath !== thumbnailPath ? (
    <img
      loading="lazy"
      decoding="async"
      alt={alt ?? (onClick ? t`Open item image` : "")}
      className={cn(
        itemVariants({ size, withPadding: false }),
        thumbnailPath && "cursor-pointer"
      )}
      key={thumbnailPath}
      // A server-rendered image can fail before React attaches `onError`, so
      // the event is lost and the broken image stays: check it on mount too.
      ref={(image) => {
        if (image?.complete && image.naturalWidth === 0) {
          setFailedPath(thumbnailPath);
        }
      }}
      onError={() => setFailedPath(thumbnailPath)}
      src={getPrivateUrl(thumbnailPath)}
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    />
  ) : (
    <div aria-hidden="true" className={cn(itemVariants({ size }))}>
      {type ? (
        <MethodItemTypeIcon className={iconVariants({ size })} type={type} />
      ) : (
        <LuBlocks className={iconVariants({ size })} />
      )}
    </div>
  );
};

export default ItemThumbnail;
