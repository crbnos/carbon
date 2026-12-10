import { NotificationEmail } from "../NotificationEmail";

/**
 * Preview fixture — mirrors what getNotificationContent builds for the
 * HelpCallCreated event. Not shipped (not exported from index.ts).
 */
export default function HelpCallCreatedPreview() {
  return (
    <NotificationEmail
      heading={"Help called"}
      preview={"Help called"}
      message={"Tom Sawyer needs help: Need a supervisor"}
      reference={"Need a supervisor"}
      recipientName={"John Doe"}
      ctaLabel={"Open help calls"}
      ctaUrl={"https://mes.carbon.ms/x/help-calls"}
      details={[
        {
          label: "Work center",
          value: "CNC Mill 1"
        },
        {
          label: "Location",
          value: "Main Plant"
        },
        {
          label: "Note",
          value: "Spindle alarm on the second setup"
        },
        {
          label: "Called by",
          value: "Tom Sawyer"
        }
      ]}
    />
  );
}
