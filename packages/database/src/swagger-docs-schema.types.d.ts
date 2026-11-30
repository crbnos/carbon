// What `@carbon/database/swagger-docs-schema` is to TypeScript, so it does not
// infer a type for the generated file's 7 MB of literals. Only the parts a
// reader reads are named.
declare const schema: {
  [part: string]: unknown;
  definitions: Record<
    string,
    {
      required?: readonly string[];
      properties: Record<
        string,
        | {
            type?: string;
            format?: string;
            enum?: readonly string[];
            description?: string;
            items?: { type?: string; format?: string };
          }
        | undefined
      >;
    }
  >;
};
export default schema;
