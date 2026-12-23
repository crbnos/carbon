-- Both tables already publish row events. Make them available to webhook subscribers.
INSERT INTO "webhookTable" ("table", "module", "name") VALUES
  ('jobOperation', 'Production', 'Job Operation'),
  ('maintenanceDispatch', 'Resources', 'Maintenance Dispatch')
ON CONFLICT ("table") DO NOTHING;
