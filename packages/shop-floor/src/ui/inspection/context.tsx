// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createContext, type ReactNode, useContext } from "react";

/** Where a lot's quiet cell save goes: a reading, a sample's verdict, a gauge pick. */
export type InspectionSaveTarget = "measurement" | "sample" | "gauge";

/**
 * Sends one cell save to the host's route for `target`. Resolves to the
 * route's status and JSON body, or null when the request never arrived (the
 * host logs that). The bodies are the MES inspection routes' own.
 */
export type InspectionSend = (
  target: InspectionSaveTarget,
  inspectionId: string,
  form: FormData
) => Promise<{ ok: boolean; body: unknown } | null>;

/** What an inspection screen needs from the app that renders it. */
export type InspectionScreenConfig = {
  send: InspectionSend;
  /** The company the lot belongs to: its name and logo in the header. */
  company: {
    name: string;
    logoLight: string | null;
    logoDark: string | null;
  };
  /** First in the desktop header: the MES sidebar's trigger. */
  headerStart?: ReactNode;
};

const InspectionScreenContext = createContext<InspectionScreenConfig | null>(
  null
);

/** Gives an inspection screen its app: how it saves and whose lot it is. */
export function InspectionScreenProvider({
  value,
  children
}: {
  value: InspectionScreenConfig;
  children: ReactNode;
}) {
  return (
    <InspectionScreenContext.Provider value={value}>
      {children}
    </InspectionScreenContext.Provider>
  );
}

/**
 * The host's config.
 *
 * @throws When no `InspectionScreenProvider` is above.
 */
export function useInspectionScreen(): InspectionScreenConfig {
  const value = useContext(InspectionScreenContext);
  if (!value) {
    throw new Error("useInspectionScreen needs an InspectionScreenProvider");
  }
  return value;
}
