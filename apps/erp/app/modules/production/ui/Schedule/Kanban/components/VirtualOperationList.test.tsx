// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { VirtualOperationList } from "./VirtualOperationList";

it("mounts only the first window of a long work center queue and keeps the dragged operation", () => {
  const ids = Array.from({ length: 2000 }, (_, i) => String(i));
  const html = renderToStaticMarkup(
    <VirtualOperationList
      ids={ids}
      activeId="1750"
      viewportRef={{ current: null }}
    >
      {(index) => <span>{ids[index]}</span>}
    </VirtualOperationList>
  );
  expect(html).toContain("<span>0</span>");
  expect(html).toContain("<span>1750</span>");
  expect(html.match(/<span>/g)!.length).toBeLessThan(20);
});
