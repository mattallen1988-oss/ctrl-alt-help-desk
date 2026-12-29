# Intune device actions

Agents can act on the requester's managed device straight from a ticket, without opening the Intune portal. This builds on the existing Intune device lookup. It is off by default.

![Intune device actions in Settings](images/intune-actions-settings.png)

## What agents can do

| Action | What it does |
|---|---|
| Sync with Intune | Makes the device check in and pull the latest policies |
| Quick virus scan | Starts a Microsoft Defender quick scan |
| Update virus definitions | Updates Microsoft Defender definitions |
| Restart now | Restarts the device right away (asks for confirmation) |
| Remote lock | Locks the screen until the user signs in again (asks for confirmation) |

Wipe, retire and delete are not offered. There is no way to turn them on.

![Action buttons under a device on a ticket](images/intune-actions-ticket.png)

## Safety rules built in

- An admin must turn it on, and chooses which actions are allowed. Restart and lock are opt in. The three safe actions are the suggested starting set.
- At the moment of the action the help desk asks Microsoft who owns the device and refuses unless it belongs to the ticket's requester. An agent cannot send an action to someone else's device by guessing an ID.
- Restart and lock need an extra confirmation.
- Each action is written to the audit log and added to the ticket as a note with the agent's name.
- Each agent can send 10 actions an hour.
- Agents need edit access to the Assets area of their role, and they must be able to see the ticket (visibility rules and the CJIS lock still apply).

## Set it up

1. In Microsoft Entra, open the app registration used for Intune lookups. Add the application permission DeviceManagementManagedDevices.PrivilegedOperations.All next to the existing read permission, then choose Grant admin consent.
2. In the help desk, open Settings, then Identity and devices. Confirm Intune is connected.
3. In Intune device actions, tick "Allow device actions from tickets" and choose the actions you want.
4. Open a ticket from a person who has a managed device, choose View Intune devices, and use the buttons.

Microsoft carries out the action in the background, so it can take a few minutes to reach the device. A "sent" message means Microsoft accepted the request, not that the device has finished.

## Limits

- Only devices matched by the requester's email address are shown.
- The device actions have been tested against a stand-in for Microsoft only. The read-only connection test has passed against a real tenant, but no action has been run there. Try Sync on a test device first.
- Giving the app the privileged permission lets that app act on all managed devices, so keep its secret protected and rotate it on a schedule.
