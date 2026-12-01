# Inspection Photo Capture Research: Best Practices Survey

## Summary

This survey looks at how 7 products set up required photos on a shop-floor step. The step can be a work instruction step or an inspection step. The questions cover the definition, required versus optional, storage, pass/fail and camera use. No product has a built-in "N named views on one step" setting. The products with the most detail (First Resonance ION, Tulip, MasterControl Mx) all model one capture field for each view. Each field carries its own label and its own required flag. A required field blocks the completion of the step. Each product stores the photo as a file row that records who took it and when. Pass/fail is a separate value from the photo in every product.

## Terms used in this file

| Term | Meaning |
|------|---------|
| capture | One item an engineer defines on a step for the operator to supply. In this survey, a capture is always a photo. Example: "Front view", required. |
| capture file | One file an operator supplies during execution, linked to a step record and, as an option, to a capture. |
| required | The operator cannot record the step until every required capture has a capture file. |
| step record | Carbon's `jobOperationStepRecord`: the result of one step for one record set. |

## Competitors Surveyed

- **SAP Digital Manufacturing (DMC) and SAP S/4HANA QM**: the enterprise reference for data collection and results recording.
- **First Resonance ION**: an MES for hardware builds. It has public docs and a public GraphQL schema, so its data model is visible.
- **Manufacturo**: an MES for complex discrete manufacturing. It has only marketing material in public.
- **Tulip**: a frontline operations platform with a camera widget and station cameras.
- **MasterControl Manufacturing Excellence (Mx)**: electronic batch and device history records with an Attachment step type.
- **1factory** and **HighQA**: quality inspection software, including FAI. Their help centers need a login.
- **AS9102 customer flow-downs** (LMI Aerospace, Northrop Grumman SG-0181, NMG Aerospace): what aerospace customers ask for as photo evidence.

## Key Consensus Patterns

### 1. One capture for each named view

- **ION**: A File field holds one file. The docs say to add one File field for each photo. The field name is the view.
- **Tulip**: Add one Image input widget for each view. Each widget writes to its own variable.
- **MasterControl Mx**: Add one Attachment Phase Step for each view. We found no multi-image setting.
- **SAP DMC**: SAP has no image parameter type. To get named views, you model one parameter for each view and put an attachment on each parameter.
- **Rationale**: A named field gives each view its own label, its own required flag and its own audit row. A count rule ("3 photos") cannot say which angle is missing.

### 2. "Required" blocks the completion of the step

- **ION**: A required field blocks the completion of the run step. Fields are optional by default.
- **Tulip**: "Mark required" shows an asterisk. The builder then sets the button to "All widgets valid" so that the button blocks.
- **1factory Traveler**: Operators cannot go to the next step until they complete the required inspections and signatures.
- **SAP QM**: An open required characteristic blocks the usage decision. A user with authorization can force completion.
- **Rationale**: The gate belongs to the action it protects. Each product names that action. No product hides it.

### 3. The definition travels with the step

- **ION**: When a run starts, ION copies each procedure field into a `RunStepField`. The copy keeps `originFieldId`.
- **MasterControl Mx**: Each Production Record inherits the Phase Steps of its published Master Template.
- **SAP DMC**: A data collection group is a reusable template. You assign it to a routing step, an operation or a material.
- **Rationale**: The executed record must keep the definition it ran against. A later edit to the template must not change history.

### 4. The photo is a file row that is separate from the result

- **ION**: `RunStepField.fileAttachmentId` points to a `FileAttachment` row. The row holds `createdBy`, `_created`, `filename` and `contentType`.
- **SAP DMC**: The file attaches to one parameter result for one SFC (shop floor control number). The limits are 25 MB and a 128-character name.
- **1factory**: The inspection record shows the name, employee ID, date, time, result and the photos.
- **Rationale**: A file row with an author and a time works for audit. The same row works for any file type, not only photos.

### 5. Pass/fail is separate from the photo

- **ION**: Pass/fail comes from a Boolean field, a Number limit or **Fail Step**. Fail Step can create an issue automatically.
- **SAP**: The valuation comes from the result value. The photo never sets the valuation.
- **Tulip**: Tulip has no built-in link. The usual pattern is a defect step that takes a photo and writes a defect row.
- **Rationale**: The operator decides pass or fail. The photo is the evidence for that decision.

### 6. The native device camera is the default on mobile

- **ION**: File fields show **Take a photo** when the browser finds a camera. ION opens the rear camera first.
- **MasterControl Mx**: **Attach File → Capture Image** opens the device camera. Choosing a file is the second path.
- **Tulip**: **Photo Input Options** set camera only, upload only, or both. Community posts prefer the native camera app on mobile because it gives better focus and resolution.
- **Rationale**: Operators already know the native camera. The device gives the best image quality.

## Answers to Research Questions

1. **What defines the capture, and where does it live?** A field on the step: ION's step field, Tulip's input widget, Mx's Phase Step. SAP uses a separate reusable group that it assigns to a step. Every product copies the definition into the executed record.
2. **Can one step require several images with names?** Not as one setting in any product. ION, Tulip and Mx use one field for each view. AS9102 customers name the views they need, for example "photo of part marking".
3. **What does "required" block, and can someone override it?** A required photo blocks the completion of the step in ION. In Tulip it blocks the button that the builder links to it. 1factory blocks the next step on required inspections and signatures, but its public material does not say that photos count. ION lets a required field allow **Not Applicable**. SAP QM lets an authorized user force completion. Tulip and Mx have no built-in override role.
4. **How do products store the photo?** As a file row linked to the result: ION's `FileAttachment`, SAP's parameter attachment, 1factory's inspection record. The row holds the author and the time. No product stores the device. The field name gives the view.
5. **How do photos connect to pass/fail and NCRs?** Pass/fail is a separate value in every product. A failed step can open an issue (ION, SAP DMC). NCRs take their own attachments (HighQA, SAP, ION).
6. **How do products handle mobile, re-takes and edits after submit?** The native camera opens from a file input (ION, Mx, Tulip). Before submit, the operator deletes the photo or takes it again. After submit, the record stays and the history shows every change. Tulip completion records cannot change. Mx needs a correction with a reason. ION needs a redline.
7. **Which terms does the industry use?** "Data collection" (SAP, Manufacturo), "field" and "file attachment" (ION), "input" and "completion record" (Tulip), "data capture" and "attachment step" (Mx). No term for "named view" is common to the products.

## Competitor-Specific Details

### SAP DMC and S/4HANA QM

- A data collection group holds parameters. Each parameter has a type (numeric, text or Boolean), limits and a **Required** flag.
- **Required Data Entries** counts values, not photos.
- QM control indicators: status 1 is "Must be processed" and status 0 is optional. Conditional statuses A and B make a characteristic required only after an earlier result.
- **Auto Log NC on Min/Max Override** logs a nonconformance when a value is out of range.

### First Resonance ION

- ION has 11 field types: File, Datetime, Boolean, String, Number, Select, Multiselect, Signoff, Tool, ION User and ION Part.
- A run step also has a free **Attachments** section. It takes any number of files, up to 100 MB each. Attachments cannot be required.
- ION separates **assets** (files an engineer adds to the procedure) from **file attachments** (files from the run).
- The upload has 3 parts:
  1. `requestFileUploadUrl` returns a signed upload URL.
  2. The client sends a PUT to that URL.
  3. `createFileAttachment` registers the file.
- `fieldHistories` records `userId`, `timestamp` and `value` for each change.

### Tulip

- **Tulip Vision** uses USB and IP cameras that a Camera Configuration assigns to a Station. **Run Device Function → Take a Picture** saves a snapshot to a variable. Vision needs the Windows Player.
- This is the closest pattern to the station camera (CCD) on slide 1 of the customer deck.
- A completion record stores the user, the station, the times and the app version.

### MasterControl Mx

- An Attachment Phase Step accepts files up to 2 GB.
- The **Review by Exception** page lists each attachment and each corrected step for the reviewer.
- A correction needs a configured reason and, as an option, a verification signature.

### Manufacturo, 1factory and HighQA

- Their public material says that photos attach to data collection (Manufacturo), to the inspection record (1factory) and to NCRs (HighQA).
- None of the 3 documents a required-photo rule or named views.

### AS9102 customer flow-downs

- AS9102 itself does not require photos.
- LMI Aerospace asks for a "photo of part marking including supplier's QA stamp".
- NMG Aerospace says part-marking verification should include a photo.
- So customers name the views they need. A named, required capture fits this need.

## Recommended Approach for Carbon

1. **Define captures as a list on the step, with a label and a required flag for each.** This follows ION's File field and Tulip's widget. It meets the user's "named angles, required or optional" ask. Do not use a count rule.
2. **Store the capture list on every step table, so the existing copy paths carry it.** Carbon copies steps through 6 tables: `procedureStep`, `methodOperationStep`, `quoteOperationStep`, `jobOperationStep`, `qualityDocumentStep` and `assemblyInstructionStep`. These copies already carry `listValues` and `fileTypes`. This follows ION's copy into `RunStepField` and Mx's template inheritance. The spec decides between a JSONB column and a child table.
3. **Store each capture file as a row in a new child table of `jobOperationStepRecord`.** Each row holds the path, the capture id (null for an extra photo), the file name, the content type, `createdBy` and `createdAt`. This follows ION's `FileAttachment`. It is the general table the user wants for future data points, for example torque curves and CSV files.
4. **Block the step record on the server and in the UI until every required capture has a file.** This follows ION and 1factory. The MES record window disables Record. The record route refuses a request with a required capture missing, so an old client cannot skip the check.
5. **Keep pass/fail as the Inspection step's `booleanValue`.** This follows ION and SAP. The existing non-conformance flow stays the same.
6. **Open the native camera with `<input type="file" accept="image/*" capture="environment">`.** Show a "Choose file" button next to it. This follows ION, Mx and Tulip's Photo Input Options. Station cameras (Tulip Vision) stay out of scope. The spec lists them as a later phase for the CCD on slide 1.
7. **Keep `jobOperationStepRecord.value` set to the first capture file's path.** The ERP job records, the quality PDF and traceability then keep working without a change.

The spec must resolve 4 questions:

- Does a required capture allow **Not Applicable**, as ION does?
- Can the operator add extra photos that no capture names, as ION's step Attachments allow?
- What happens to the capture files when the operator deletes (undoes) a step record?
- Do capture definitions apply to step types other than Inspection, for example File?

## Sources

- https://learning.sap.com/courses/configuring-sap-digital-manufacturing-for-execution-basic-data-and-configuration/creating-data-collections
- https://help.sap.com/doc/13c9f83611f94a5ab2c94f23cacfc217/latest/en-US/SAP_DMC_FSD_enUS.pdf
- https://community.sap.com/t5/supply-chain-management-blog-posts-by-sap/attach-file-evidences-in-data-collections-and-non-conformances/ba-p/13853345
- https://community.sap.com/t5/supply-chain-management-blog-posts-by-sap/attach-file-evidences-in-data-collections-and-non-conformances-sap-digital/ba-p/13507952
- https://learning.sap.com/courses/implementing-sap-s-4hana-quality-management/performing-result-recording_d5655b44-ab29-4126-86d3-b7de9cde7fe1
- https://help.sap.com/doc/b870b6ebcd2e4b5890f16f4b06827064/1909.000/en-US/WN_OP1909_EN.pdf
- https://docs.firstresonance.io/build-hardware/procedures/step-field-types
- https://docs.firstresonance.io/build-hardware/procedures
- https://docs.firstresonance.io/build-hardware/runs-and-execution/step-execution.md
- https://docs.firstresonance.io/build-hardware/runs-and-execution/redlines-and-deviations.md
- https://docs.firstresonance.io/build-hardware/labels-and-scanning/scanning/set-up-scanners-and-cameras.md
- https://docs.firstresonance.io/administration/quality-settings/configure-issue-creation-and-approvals.md
- https://docs.firstresonance.io/administration/production-settings/configure-run-enforcement.md
- https://docs.firstresonance.io/api-reference/guides/file-upload
- https://docs.firstresonance.io/api-reference/types/RunStepField.md
- https://docs.firstresonance.io/api-reference/types/FileAttachment.md
- https://docs.firstresonance.io/api-reference/types/FieldHistory.md
- https://manufacturo.com/manufacturo-manufacturing-management-software/process-and-procedures/
- https://manufacturo.com/manufacturo-manufacturing-management-software/shopfloor-operations/
- https://manufacturo.com/manufacturo-manufacturing-management-software/nonconformance/
- https://manufacturo.com/resources/blog/traceability-software-for-manufacturing-definition-examples-and-7-key-features/
- https://support.tulip.co/docs/adding-input-widgets-to-normal-steps
- https://support.tulip.co/docs/form-steps
- https://support.tulip.co/docs/data-validation-for-input-widgets
- https://support.tulip.co/docs/completions
- https://support.tulip.co/docs/gxp-data-collection
- https://support.tulip.co/docs/vision-snapshots
- https://support.tulip.co/docs/getting-started-with-vision
- https://support.tulip.co/r230/docs/en/mobile-camera-app
- https://community.tulip.co/t/using-mobile-device-camera-app-to-take-high-resolution-and-focused-pictures/10485
- https://currentcloud.onlinehelp.mastercontrol.com/2024.1/en_us/Content/Production%20Records/Master%20Templates/Phase_Data_Types_and_Properties.htm
- https://currentcloud.onlinehelp.mastercontrol.com/2024.1/en_us/Content/Production%20Records/Production%20Records/Complete_a_Production_Record.htm
- https://currentcloud.onlinehelp.mastercontrol.com/2024.1/en_us/Content/Production%20Records/Production%20Records/Review_by_Exception.htm
- https://1factory.com/manufacturing-quality.html
- https://www.1factory.com/industries/medical-device-quality.html
- https://www.1factory.com/traveler-mes.html
- https://highqa.com/non-conforming-reporting-defects-management/
- https://www.lmiaerospace.com/application/files/9816/9928/4663/FAI_STD-001.pdf
- https://cdn.northropgrumman.com/-/media/Supplier-Documents/Quality-Documents/SG-0181_R08-23/Revisions/SG-0181FAI-Guide.pdf
- https://www.nmgaerospace.com/wp-content/uploads/2024/06/QP_7_4_1_003_Supplier_Quality_Procurement_Requirements-4.pdf
