# Brand integration — DEPRECATED (scaffold-era)

> This file described how the docs app was _first_ stood up: baking `@carbon/config` theme tokens, Geist fonts, a `.dark` mode, Fumadocs `--color-fd-*` variable mapping, and a Tailwind-Typography `.prose` collision fix. **The shipped `docs` does none of that.**

The real app is **standalone and light-only**:

- **No `@carbon/react`, no Geist, no dark mode.** It uses **Archivo** (body) + **JetBrains Mono** (mono) and a **warm-paper palette** styled with **`ed-*` @theme tokens** from `docs/app/global.css` (`bg-ed-paper`, `text-ed-ink`, `border-ed-hairline`, accent `ed-brand-ink`).
- Shiki maps both "light" and "dark" to `github-dark-default` precisely _because_ there is no dark mode.
- The Carbon wordmark lockup is `docs/public/carbon-word-light.svg` (mark + "carbon"); the `*-light` assets are dark ink for the light background.

**Use instead:** `references/design-language.md` for the real palette/fonts/conventions, and the live components in `docs/components/{editorial,api}/` as the source of truth. Ignore the `@carbon/config`/Geist/dark-mode guidance that used to live here.
