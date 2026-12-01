---
paths:
  - "packages/documents/src/email/**"
  - "packages/jobs/src/inngest/functions/notifications/**"
  - "packages/jobs/src/inngest/functions/tasks/changelog-dispatch*"
---

# Email design: every email is the notification card

Applies when you write or change an email template in
`packages/documents/src/email/`, or a job that renders and sends one. Carbon
sends one kind of email: the card `NotificationEmail` renders. Transactional,
lifecycle and broadcast mail is the same card with different copy. A new email
that looks different from a notification is a bug.

## Do

- Write the template as `packages/documents/src/email/<Name>Email.tsx`. Copy
  `MfaRequiredEmail.tsx` for one call to action, `NotificationEmail.tsx` when there
  are label/value details. Export it from `src/email/index.ts`.
- Keep every piece of the card, top to bottom: `EmailThemeProvider` with a
  `Preview` and `notificationStyles`; the `nf-body` body; the 560px `nf-card`
  container (radius 16, 1px border); `<Logo />`; the eyebrow (the category);
  the one-line heading; the greeting; the `nf-callout` box; one `Button`
  (`components/Button.tsx`); the "Or open this link in your browser:" fallback; the footer.
- Greet ("Hi {name},") only a Carbon user with a name. A bare address (a
  changelog subscriber) gets no greeting.
- Put a record's message and its label/value rows in the callout box. An
  announcement with no record sets its description as centred prose instead.
- Always show the fallback link, for clients that strip buttons.
- Add a footer (why they got it, plus "Manage notification settings" or
  "Unsubscribe") when the reader might not know why they got the email.
- Give a card class of its own `flatCardOnPhones`, so on a phone the card is
  the whole screen.
- Set backgrounds through `nf-*` classes and text colours through
  `getEmailThemeClasses()`, so the dark-mode overrides can flip them.
- Read colours from `emailTheme`. When you change a light colour, re-measure its
  dark twin from a real Gmail iOS screenshot and update `emailTheme.dark`: that
  palette is Gmail's own inversion of the light one.
- Write every dark-mode rule through `darkModeMedia`.
- Use off-black `#0e0e0e` and off-white `#fefefe`; some clients auto-invert pure
  black and white.
- Render in the job with `render(NameEmail({ ...props }))` from `react-email`:
  a function call, no JSX in `@carbon/jobs`.
- Send company mail through the `carbon/send-email` event or `sendCompanyEmail`,
  which follow the company's email delivery method. Send Carbon's own mail (no
  company) with `sendEmail` from `@carbon/lib/email.server`.
- Send a `text` alternative with every `html`, built from the same content.
- Give broadcast mail a `List-Unsubscribe` header and a footer link to where
  the reader turns it off.
- Link text a customer typed only through `renderInlineLinks` against the ERP origin.
- Add the preview fixture (`previews/<Name>Email.tsx`, obviously-sample values
  such as "Acme Manufacturing") in the same change, and look at it in light and
  dark with `pnpm --filter @carbon/documents email:previews`.

## Never

- Build email HTML by string concatenation.
- Use a background image or gradient, or give the page a colour in light mode.
  Gmail's iOS app inverts colours itself but never an image, so text turns white
  on a white card.
- Write a raw `@media (prefers-color-scheme: dark)` block, or key a rule on
  `data-ogsc`, `data-ogsb`, `.gmail_dark` or `[data-darkmode]`.
- Set an inline `background-color` on a themed box: it beats the dark overrides.
- Give a content prop a sample default. Sample data lives in the preview only;
  `VerificationEmail` still defaults its props, so do not copy it.
- Swap the logo for dark mode, or delete an image an email has referenced: mail
  already sent still loads it.
- Put more than one button in an email.

## Enforced by a check

- `darkModeMedia` throws on a selector with no class.
- `pnpm --filter @carbon/documents typecheck` for the templates.

## Copy from

- A notification with details: `packages/documents/src/email/NotificationEmail.tsx`.
- One call to action: `packages/documents/src/email/MfaRequiredEmail.tsx`.
- An announcement with no record: `packages/documents/src/email/ChangelogEntryEmail.tsx`.
- A document email's card: `packages/documents/src/email/components/DocumentCard.tsx`.
- The `text` part and the unsubscribe header: `entryEmailContent`
  (`packages/jobs/src/inngest/functions/tasks/changelog-dispatch.feed.ts`) and
  `packages/jobs/src/inngest/functions/tasks/changelog-dispatch.ts`.
- The dark palette and the Outlook guard: `emailTheme`, `darkModeMedia`
  (`packages/documents/src/email/components/Theme.tsx`).

## See also

- `packages/documents/AGENTS.md`
