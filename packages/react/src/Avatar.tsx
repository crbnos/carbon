// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";
import { parseGeneratedAvatar } from "@carbon/utils/avatar";
import { getColorByValue } from "@carbon/utils/color";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import {
  Children,
  createContext,
  forwardRef,
  isValidElement,
  useContext,
  useMemo,
  useState
} from "react";

import { cn } from "./utils/cn";
import {
  generatedAvatarClassName,
  generatedAvatarUrl
} from "./utils/generatedAvatarImage";

export const avatarVariants = cva(
  "flex flex-shrink-0 overflow-hidden rounded-full items-center justify-center font-medium",
  {
    variants: {
      size: {
        "2xl": "h-32 w-32 text-6xl",
        xl: "h-24 w-24 text-4xl",
        lg: "h-16 w-16 text-2xl",
        md: "h-12 w-12 text-base",
        sm: "h-8 w-8 text-xs",
        xs: "h-6 w-6 text-xxs",
        xxs: "h-4 w-4 text-[0.5rem] tracking-tight"
      },
      isGroup: {
        true: "ring-2 ring-background"
      }
    },
    defaultVariants: {
      size: "sm",
      isGroup: false
    }
  }
);

export interface AvatarProps
  extends ComponentProps<"span">, VariantProps<typeof avatarVariants> {
  name?: string;
  src?: string;
  /** The name is shown as text beside the avatar: hide the image from
   *  assistive tech so the name is not read twice ("Jane Doe Jane Doe"). */
  decorative?: boolean;
}

const Avatar = forwardRef<HTMLSpanElement, AvatarProps>(
  ({ className, name, src, size, children, decorative, ...props }, ref) => {
    const isGroup = !!useAvatarGroupContext()?.limit;
    const avatarInitials = getInitials(name ?? "");
    // `src` may be a generated-avatar value from `user.avatarUrl` rather than a
    // URL. The app draws that on the server (`/file/avatar/:value`), so it is a
    // plain image in the first HTML, cached by the browser after one load.
    const generated = useMemo(() => parseGeneratedAvatar(src), [src]);
    const imageSrc = generated && src ? generatedAvatarUrl(src) : src;
    // Remember which source failed, so a new `src` (a changed avatar) is tried.
    const [failedSrc, setFailedSrc] = useState<string>();
    const error = imageSrc !== undefined && imageSrc === failedSrc;

    const colorValue = getColorByValue(name ?? "", "light");
    const background = colorValue?.background;
    const color = colorValue?.color;

    return imageSrc && !error ? (
      <img
        className={cn(
          avatarVariants({ size, isGroup }),
          "object-cover bg-muted-foreground border border-muted",
          generated && generatedAvatarClassName(generated.style),
          className
        )}
        alt={decorative ? "" : (name ?? "avatar")}
        data-avatar={size ?? "sm"}
        src={imageSrc}
        onError={() => setFailedSrc(imageSrc)}
      />
    ) : (
      <span
        className={cn(
          avatarVariants({
            size,
            isGroup
          }),
          "bg-muted-foreground",
          className
        )}
        style={name ? { background, color } : undefined}
        data-avatar={size ?? "sm"}
        // Initials read as letters ("J D"); the avatar is named after the
        // person instead, as its image would be.
        {...(decorative
          ? { "aria-hidden": true }
          : avatarInitials
            ? { role: "img", "aria-label": name }
            : {})}
        {...props}
        ref={ref}
      >
        <>
          {avatarInitials ? (
            <span
              aria-hidden
              className="text-foreground no-underline"
              style={name ? { color } : undefined}
            >
              {avatarInitials}
            </span>
          ) : (
            <svg
              viewBox="0 0 128 128"
              className="h-full w-full text-muted"
              role="img"
              style={name ? { color } : undefined}
              aria-label=" avatar"
            >
              <path
                fill="currentColor"
                d="M103,102.1388 C93.094,111.92 79.3504,118 64.1638,118 C48.8056,118 34.9294,111.768 25,101.7892 L25,95.2 C25,86.8096 31.981,80 40.6,80 L87.4,80 C96.019,80 103,86.8096 103,95.2 L103,102.1388 Z"
              ></path>
              <path
                fill="currentColor"
                d="M63.9961647,24 C51.2938136,24 41,34.2938136 41,46.9961647 C41,59.7061864 51.2938136,70 63.9961647,70 C76.6985159,70 87,59.7061864 87,46.9961647 C87,34.2938136 76.6985159,24 63.9961647,24"
              ></path>
            </svg>
          )}
        </>
      </span>
    );
  }
);
Avatar.displayName = "Avatar";

type AvatarGroupContextValue = {
  count?: number;
  limit?: number;
  size: ComponentProps<typeof Avatar>["size"];
};

const AvatarGroupContext = createContext<AvatarGroupContextValue>({
  size: undefined
});

const AvatarGroupProvider = ({
  children,
  count,
  limit,
  size
}: {
  children?: ReactNode;
  count: number;
  limit?: number;
  size?: ComponentProps<typeof Avatar>["size"];
}) => {
  return (
    <AvatarGroupContext.Provider value={{ count, limit, size }}>
      {children}
    </AvatarGroupContext.Provider>
  );
};

const useAvatarGroupContext = () => useContext(AvatarGroupContext);

export interface AvatarGroupProps extends HTMLAttributes<HTMLDivElement> {
  limit?: number;
  size?: ComponentProps<typeof Avatar>["size"];
}

const AvatarGroup = forwardRef<HTMLDivElement, AvatarGroupProps>(
  ({ children, className, limit, size = "sm", ...props }, ref) => {
    return (
      <AvatarGroupProvider
        count={countListed(children)}
        limit={limit}
        size={size}
      >
        <div
          ref={ref}
          className={cn(
            "flex items-center justify-start -space-x-2 [&>*:not(:first-of-type)]:mask-radial",
            className
          )}
          {...props}
        >
          {children}
        </div>
      </AvatarGroupProvider>
    );
  }
);
AvatarGroup.displayName = "AvatarGroup";

// The group counts its list's avatars as it renders. The list used to report
// the count back by setting the group's state while it rendered, which React
// rejects, and the server could not render the "+N" at all.
function countListed(groupChildren: ReactNode) {
  const list = Children.toArray(groupChildren).find(
    (child) => isValidElement(child) && child.type === AvatarGroupList
  );
  return isValidElement<{ children?: ReactNode }>(list)
    ? Children.count(list.props.children)
    : 0;
}

const AvatarGroupList = ({ children }: { children?: ReactNode }) => {
  const { limit } = useAvatarGroupContext();

  return <>{limit ? Children.toArray(children).slice(0, limit) : children}</>;
};

export interface AvatarOverflowIndicatorProps extends HTMLAttributes<HTMLSpanElement> {}

const AvatarOverflowIndicator = forwardRef<
  HTMLSpanElement,
  HTMLAttributes<HTMLSpanElement> & AvatarOverflowIndicatorProps
>(({ className, ...props }, ref) => {
  const { limit, count, size } = useAvatarGroupContext();
  if (!limit || !count || count <= limit) return null;
  return (
    <span
      ref={ref}
      className={cn(
        avatarVariants({ size, isGroup: true }),
        "relative flex bg-muted-foreground ring-2 ring-background",
        className
      )}
      {...props}
    >
      +{count! - limit!}
    </span>
  );
});
AvatarOverflowIndicator.displayName = "AvatarOverflowIndicator";

function getInitials(name: string) {
  const names = name.trim().split(" ");
  const firstName = names[0] ?? "";
  const lastName = names.length > 1 ? names[names.length - 1] : "";
  return firstName && lastName
    ? `${firstName.charAt(0)}${lastName.charAt(0)}`
    : firstName.charAt(0);
}

export { Avatar, AvatarGroup, AvatarGroupList, AvatarOverflowIndicator };
