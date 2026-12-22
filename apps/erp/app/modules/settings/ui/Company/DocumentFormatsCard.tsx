// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  type DocumentFormats,
  documentFormatsSchema
} from "@carbon/documents/utils";
import { useControlField, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Hidden, Select, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { documentFormatOptions } from "~/utils/document-formats";
import { path } from "~/utils/path";

export function DocumentFormatsCard({ formats }: { formats: DocumentFormats }) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction<{ data: unknown }>({
    onSuccess: ({ data }) => {
      if (data) toast.success(t`Updated document language and formats`);
    }
  });

  return (
    <Card>
      <ValidatedForm
        method="post"
        action={path.to.company}
        validator={documentFormatsSchema}
        defaultValues={formats}
        fetcher={fetcher}
      >
        <CardHeader>
          <CardTitle>
            <Trans>Document Language and Formats</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              PDFs and the emails that carry them print dates and numbers this
              way. A document template or a single document can set its own.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Hidden name="intent" value="formats" />
          <DocumentFormatsFields saved={formats} />
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={!permissions.has(Permissions.Settings.Company.Edit)}
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
}

function DocumentFormatsFields({ saved }: { saved: DocumentFormats }) {
  const { t } = useLingui();
  const [language] = useControlField<DocumentFormats["language"]>("language");
  const options = documentFormatOptions(language || saved.language);
  return (
    <div className="grid grid-cols-1 gap-4 max-w-[640px] md:grid-cols-3">
      <Select name="language" label={t`Language`} options={options.language} />
      <Select
        name="dateFormat"
        label={t`Date format`}
        options={options.dateFormat}
      />
      <Select
        name="numberFormat"
        label={t`Number format`}
        options={options.numberFormat}
      />
    </div>
  );
}
