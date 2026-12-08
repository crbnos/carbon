// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Copy, Input, InputGroup, InputRightElement } from "@carbon/react";

export default function WebhookUrlInput({
  url,
  className
}: {
  url: string;
  className?: string;
}) {
  return (
    <InputGroup className={className}>
      <Input value={url} readOnly />
      <InputRightElement>
        <Copy text={url} />
      </InputRightElement>
    </InputGroup>
  );
}
