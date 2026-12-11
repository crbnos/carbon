# Research: enrolled console terminals

How shared-device products set up a device once and then let people sign in with a short code. We studied point-of-sale and shop-floor tools, not ERPs, because they solved this first.

## Findings

| Product | How the device signs in | How a person signs in | How a device is removed |
| --- | --- | --- | --- |
| Square POS | An admin creates a device code in the Dashboard and picks the location. The code is entered once on the device. An unused code expires after 48 hours. | Team members clock in with a personal passcode. Their permission group decides what they can do. | Resetting the device code signs the paired device out. |
| Toast POS | A user with the "Terminal Setup" permission enters their access code to set up a new or reset device. | Employees use a POS access code (PIN), separate from their web login. The code is unique within a location. | The device is reset or reinitialized. |
| Tulip Player | The computer is registered once to the instance. It is then linked to a station, and stations can be configured in bulk through station groups. | Operators sign in with a badge ID. | The station is unlinked in the instance. |

## What they agree on

- The device and the person are two identities. The device is enrolled once; people sign in on top of it.
- A device is bound to a place (a location or a station) when it is enrolled.
- Enrollment is a one-time code or a privileged person's sign-in, never a shared password.
- An unused enrollment code expires.
- The device credential gives no access to administration (Square: a device code cannot open the Dashboard).
- An admin can remove a device from the web, and that signs it out.
- Bulk setup works by group (Tulip station groups), not by walking to each device.

## Sources

- Square, "Set up device codes": https://squareup.com/help/us/en/article/8339-set-up-device-codes
- Square, "Manage devices by location": https://square.com/help/ca/en/article/5586-manage-devices-by-location
- Toast, "Log in to a Toast product or device": https://support.toasttab.com/en/article/Log-in-to-a-Toast-Product-or-Device
- Toast, "Find or edit an employee's POS access code": https://support.toasttab.com/en/article/Find-or-Edit-an-Employee-s-POS-Access-Code
- Tulip, "Tulip Player overview": https://support.tulip.co/docs/tulip-player-overview
- Tulip, "How to run an app in the Tulip Player": https://support.tulip.co/docs/en/how-to-run-an-app-in-the-tulip-player
