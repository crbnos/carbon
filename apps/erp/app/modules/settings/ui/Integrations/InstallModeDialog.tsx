// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getAppUrl } from "@carbon/auth";
import type { OAuthConnectStep } from "@carbon/ee";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  ChoiceCardGroup,
  Copy,
  cn,
  FormControl,
  FormHelperText,
  FormLabel,
  Input,
  InputGroup,
  InputRightElement,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  RadioGroup,
  RadioGroupButton,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { LuCheck, LuTriangleAlert } from "react-icons/lu";
import {
  connectEnvironmentLabel,
  OWN_APP_FIELD_MAX_LENGTH
} from "~/modules/settings/settings.utils";
import { path } from "~/utils/path";

export type InstallMode = {
  id: string;
  label: string;
  description: string;
};

/**
 * What the connect step needs: the descriptor's environments, whether this
 * deployment has its own app (`oauth.clientId`), and the callback path a
 * company's own app must register.
 */
export type ConnectStepProps = {
  step: OAuthConnectStep;
  hasCarbonApp: boolean;
  redirectUri: string;
};

/**
 * Pick an install mode BEFORE consent, and, for an integration with a connect
 * step, the provider environment and the OAuth app.
 *
 * Deliberately not a `ValidatedForm`: nothing is persisted from the mode
 * step. The mode is a redirect parameter to the connect route, which turns it
 * into the requested OAuth scopes server-side. The connect step posts to that
 * route as a full-page form, because it may carry a client secret and the
 * route answers with a redirect to the provider.
 *
 * The copy has to carry one awkward fact plainly — the platform does not name
 * this role. Brex, BILL and Coupa all expose an explicit "spend without the
 * ledger" posture and Ramp does not, so Carbon is building on its scope split
 * rather than a documented product mode. A customer choosing here is choosing
 * something they cannot go and verify in Ramp's own UI, and the dialog should not
 * imply otherwise.
 */
export function InstallModeDialog({
  open = true,
  integrationId,
  integrationName,
  modes,
  connectStep,
  onClose,
  onChoose
}: {
  open?: boolean;
  integrationId: string;
  integrationName: string;
  modes: InstallMode[];
  connectStep?: ConnectStepProps;
  onClose: () => void;
  /** Without a connect step: start the connect in the chosen mode. */
  onChoose: (modeId: string) => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <InstallModeDialogBody
          integrationId={integrationId}
          integrationName={integrationName}
          modes={modes}
          connectStep={connectStep}
          onClose={onClose}
          onChoose={onChoose}
        />
      </ModalContent>
    </Modal>
  );
}

function InstallModeDialogBody({
  integrationId,
  integrationName,
  modes,
  connectStep,
  onClose,
  onChoose
}: {
  integrationId: string;
  integrationName: string;
  modes: InstallMode[];
  connectStep?: ConnectStepProps;
  onClose: () => void;
  onChoose: (modeId: string) => void;
}) {
  const { t } = useLingui();
  const [selected, setSelected] = useState<string | null>(modes[0]?.id ?? null);
  const [onConnectStep, setOnConnectStep] = useState(modes.length === 0);

  if (connectStep && onConnectStep) {
    return (
      <ConnectAppStep
        integrationId={integrationId}
        integrationName={integrationName}
        mode={selected}
        connectStep={connectStep}
        onBack={modes.length > 0 ? () => setOnConnectStep(false) : undefined}
        onClose={onClose}
      />
    );
  }

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>How will you use {integrationName}?</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            This cannot be changed later — {integrationName} allows only one
            connected accounting system, so the choice decides what Carbon is
            permitted to do. To switch, you would uninstall and reconnect.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        {/* A real radio group, not N `aria-pressed` buttons: one tab stop,
              arrow keys move between the options, and a screen reader is told
              they are mutually exclusive. `RadioGroupButton` leaves Enter free
              for Continue below, which is exactly this screen's shape. */}
        <RadioGroup
          value={selected ?? undefined}
          onValueChange={setSelected}
          aria-label={t`Install mode`}
          className="flex flex-col gap-3"
        >
          {modes.map((mode) => {
            const isSelected = selected === mode.id;
            return (
              <RadioGroupButton
                key={mode.id}
                value={mode.id}
                autoFocus={isSelected}
                className={cn(
                  // The options read as cards, so drop the button size's fixed
                  // height and single-line clamp.
                  "h-auto w-full items-start justify-start whitespace-normal rounded-lg border p-4 text-left",
                  isSelected
                    ? "border-primary bg-accent"
                    : "border-border hover:bg-accent/50"
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground"
                  )}
                >
                  {isSelected && <LuCheck className="size-3" />}
                </span>
                <span className="flex flex-col gap-1">
                  <span className="text-sm font-medium">{mode.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {mode.description}
                  </span>
                </span>
              </RadioGroupButton>
            );
          })}
        </RadioGroup>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          isDisabled={!selected}
          onClick={() => {
            if (!selected) return;
            if (connectStep) setOnConnectStep(true);
            else onChoose(selected);
          }}
        >
          <Trans>Continue</Trans>
        </Button>
      </ModalFooter>
    </>
  );
}

type AppChoice = "carbon" | "own";

/**
 * Which environment, and whose app. The deployment's app is offered only where
 * it is registered; everywhere else the company enters its own. The form posts
 * to the connect route, which stages the secret and redirects to consent.
 */
function ConnectAppStep({
  integrationId,
  integrationName,
  mode,
  connectStep,
  onBack,
  onClose
}: {
  integrationId: string;
  integrationName: string;
  mode: string | null;
  connectStep: ConnectStepProps;
  onBack?: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useLingui();
  const { step, hasCarbonApp, redirectUri } = connectStep;
  const [environment, setEnvironment] = useState(step.environments[0]?.id);
  const [appChoice, setAppChoice] = useState<AppChoice>("carbon");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [testCompany, setTestCompany] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const fieldId = useId();

  const offersCarbonApp =
    hasCarbonApp && environment === step.carbonAppEnvironment;
  const app: AppChoice = offersCarbonApp ? appChoice : "own";
  const needsTestCompany = !!step.environments.find(
    (option) => option.id === environment
  )?.testData;
  const canConnect =
    !!environment &&
    (!needsTestCompany || testCompany) &&
    (app === "carbon" ||
      (clientId.trim().length > 0 && clientSecret.trim().length > 0));
  const redirectUrl = `${getAppUrl()}${redirectUri}`;

  return (
    // `contents`: the form adds no box, so the modal's own layout holds.
    <form
      method="post"
      action={path.to.api.integrationOAuthConnect(integrationId)}
      className="contents"
      onSubmit={() => setIsSubmitting(true)}
    >
      {mode && <input type="hidden" name="mode" value={mode} />}
      <input type="hidden" name="environment" value={environment ?? ""} />
      <input type="hidden" name="app" value={app} />
      {needsTestCompany && testCompany && (
        <input type="hidden" name="testCompany" value="on" />
      )}
      <ModalHeader>
        <ModalTitle>
          <Trans>Connect {integrationName}</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            Fixed for this install. Once documents sync, the environment is
            fixed for this company.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          <ChoiceCardGroup
            label={t`Environment`}
            value={environment ?? ""}
            onChange={setEnvironment}
            options={step.environments.map((option) => ({
              value: option.id,
              title: connectEnvironmentLabel(i18n, option)
            }))}
            direction="row"
            autoFocus
          />
          {needsTestCompany && (
            <VStack spacing={3}>
              <Alert variant="destructive">
                <LuTriangleAlert />
                <AlertTitle>
                  <Trans>Not for a company with real books</Trans>
                </AlertTitle>
                <AlertDescription>
                  <Trans>
                    Carbon posts {integrationName}'s demo data to this company's
                    ledger, and it stays there. Connect the sandbox only to a
                    test company.
                  </Trans>
                </AlertDescription>
              </Alert>
              <div
                className="flex items-center gap-2"
                data-testid={getTestId("field", "testCompany")}
              >
                <Checkbox
                  id={`${fieldId}-test-company`}
                  isChecked={testCompany}
                  onCheckedChange={(checked) =>
                    setTestCompany(checked === true)
                  }
                />
                <label
                  htmlFor={`${fieldId}-test-company`}
                  className="text-sm font-medium"
                >
                  <Trans>This is a test company</Trans>
                </label>
              </div>
            </VStack>
          )}
          {offersCarbonApp && (
            <ChoiceCardGroup<AppChoice>
              label={t`App`}
              value={appChoice}
              onChange={setAppChoice}
              options={[
                { value: "carbon", title: t`Carbon's ${integrationName} app` },
                { value: "own", title: t`Your own ${integrationName} app` }
              ]}
              direction="row"
            />
          )}
          {app === "own" && (
            <VStack spacing={3}>
              {!offersCarbonApp && (
                <span className="text-xs font-medium text-muted-foreground">
                  <Trans>Your own {integrationName} app</Trans>
                </span>
              )}
              <FormControl
                id={`${fieldId}-client-id`}
                isRequired
                data-testid={getTestId("field", "clientId")}
              >
                <FormLabel>
                  <Trans>Client ID</Trans>
                </FormLabel>
                <Input
                  id={`${fieldId}-client-id`}
                  name="clientId"
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  maxLength={OWN_APP_FIELD_MAX_LENGTH}
                  autoComplete="off"
                />
              </FormControl>
              <FormControl
                id={`${fieldId}-client-secret`}
                isRequired
                data-testid={getTestId("field", "clientSecret")}
              >
                <FormLabel>
                  <Trans>Client secret</Trans>
                </FormLabel>
                <Input
                  id={`${fieldId}-client-secret`}
                  type="password"
                  name="clientSecret"
                  value={clientSecret}
                  onChange={(event) => setClientSecret(event.target.value)}
                  maxLength={OWN_APP_FIELD_MAX_LENGTH}
                  // Chrome ignores "off" on a password field and would fill
                  // the Carbon login here, or save this secret as it.
                  autoComplete="new-password"
                />
                <FormHelperText>
                  <Trans>Stored encrypted.</Trans>
                </FormHelperText>
              </FormControl>
              <FormControl
                id={`${fieldId}-redirect-url`}
                data-testid={getTestId("field", "redirectUrl")}
              >
                <FormLabel>
                  <Trans>Redirect URL</Trans>
                </FormLabel>
                <InputGroup>
                  <Input
                    id={`${fieldId}-redirect-url`}
                    value={redirectUrl}
                    isReadOnly
                  />
                  <InputRightElement>
                    <Copy text={redirectUrl} label={t`Copy redirect URL`} />
                  </InputRightElement>
                </InputGroup>
                <FormHelperText>
                  <Trans>Add it to your app's redirect URLs.</Trans>
                </FormHelperText>
              </FormControl>
            </VStack>
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onBack ?? onClose}>
          {onBack ? <Trans>Back</Trans> : <Trans>Cancel</Trans>}
        </Button>
        <Button
          type="submit"
          isDisabled={!canConnect || isSubmitting}
          isLoading={isSubmitting}
          data-testid={getTestId("action", "submit")}
        >
          <Trans>Connect</Trans>
        </Button>
      </ModalFooter>
    </form>
  );
}
