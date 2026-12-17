// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  Button,
  Checkbox,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ScrollArea,
  Spinner
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import type { loader } from "~/routes/api+/production.traveler-packet";
import { path } from "~/utils/path";

type TravelerPacketModalProps = {
  /** The jobs to print, in print order. */
  jobIds: string[];
  open: boolean;
  onClose: () => void;
};

/**
 * Prints the jobs' travelers as one PDF: each make method's traveler page,
 * then the PDFs and images on its Files tabs. The user can untick a file for
 * this print; a file that is neither PDF nor image is listed as not printed.
 */
const TravelerPacketModal = ({
  jobIds,
  open,
  onClose
}: TravelerPacketModalProps) => (
  <Modal
    open={open}
    onOpenChange={(next) => {
      if (!next) onClose();
    }}
  >
    <ModalContent size="large">
      <TravelerPacketBody jobIds={jobIds} onClose={onClose} />
    </ModalContent>
  </Modal>
);

function TravelerPacketBody({
  jobIds,
  onClose
}: Omit<TravelerPacketModalProps, "open">) {
  const query = useLoaderQuery<typeof loader>(
    jobIds.length > 0 ? path.to.api.travelerPacket(jobIds) : null
  );
  // The files the user unticked; every printable file starts ticked.
  const [skipped, setSkipped] = useState<string[]>([]);
  const toggle = (filePath: string) =>
    setSkipped((current) =>
      current.includes(filePath)
        ? current.filter((other) => other !== filePath)
        : [...current, filePath]
    );

  const jobs = query.data?.jobs;
  const onPrint = () => {
    window.open(path.to.file.jobTravelers(jobIds, skipped), "_blank");
    onClose();
  };

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Print Travelers</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            Each job's traveler, followed by the PDFs and images on its Files
            tabs.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        {query.isError ? (
          <div className="flex w-full items-center justify-between gap-2 text-sm text-muted-foreground">
            <Trans>Couldn't load the jobs' files.</Trans>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => query.refetch()}
            >
              <Trans>Retry</Trans>
            </Button>
          </div>
        ) : !jobs ? (
          <div className="flex w-full items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-3" />
            <Trans>Loading files</Trans>
          </div>
        ) : (
          <ScrollArea className="max-h-[50dvh] w-full">
            <ul className="flex w-full flex-col gap-4">
              {jobs.map((job) => (
                <li key={job.id} className="flex flex-col gap-1">
                  <span className="text-sm font-medium">{job.jobId}</span>
                  {job.methods.map((method) => (
                    <div key={method.id} className="flex flex-col">
                      {job.methods.length > 1 && (
                        <span className="text-xs text-muted-foreground">
                          {method.itemReadableId}
                        </span>
                      )}
                      {method.files.length === 0 ? (
                        <span className="px-3 py-1 text-xs text-muted-foreground">
                          <Trans>No files</Trans>
                        </span>
                      ) : (
                        <ul className="divide-y rounded-lg border">
                          {method.files.map((file) => (
                            <li key={file.path}>
                              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                                <Checkbox
                                  checked={
                                    !!file.type && !skipped.includes(file.path)
                                  }
                                  disabled={!file.type}
                                  onCheckedChange={() => toggle(file.path)}
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  {file.name}
                                </span>
                                {!file.type && (
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    <Trans>Not printed</Trans>
                                  </span>
                                )}
                              </label>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </ScrollArea>
        )}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button isDisabled={!jobs} onClick={onPrint}>
          <Trans>Print</Trans>
        </Button>
      </ModalFooter>
    </>
  );
}

export default TravelerPacketModal;
