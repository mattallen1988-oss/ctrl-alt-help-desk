# Systems down detector

The help desk can watch the systems your staff depend on, such as the computer aided dispatch (CAD) server, email gateway or a core switch. When one stops answering, a red bar appears across the top of every agent screen, the wallboard and status board show it, and Teams gets one alert. When it answers again, Teams gets one more.

![Systems page](images/systems-page.png)

## Add a system (admins)

1. Open **Systems** in the Service desk menu.
2. Enter a name, such as "CAD server".
3. Enter either a web address (`https://cad.example.org`) or a host and port (`10.0.0.5:443`). A web address counts as up when the system answers with anything other than a server error (HTTP 500 or higher). A host and port counts as up when the port accepts a connection.
4. Choose **Add system**. It is checked right away.

Under **Options** you can change how often it is checked (every 60 seconds by default, never faster than 30) and how many failed checks in a row make it "down" (2 by default, so one dropped packet does not raise an alarm).

## What people see

- A red bar at the top of every agent screen with the names of systems that are down and a link to the Systems page.
- The wallboard shows a red bar, and the status board shows a red card for each system that is down, with how long it has not answered. Only the name is shown, never the address.
- The Systems page lists every system with its state, last check, response time, last error and 30 days of history.
- Teams gets a card when a system goes down and another when it recovers (if a Teams channel is set up under Settings).

![Status board with systems down](images/status-board-systems.png)

## Maintenance windows

While a maintenance window is running, down systems are shown as "Maintenance" on the Systems page, the red bar and wallboards stay quiet, and no Teams alerts are sent. See Using the Help Desk, Maintenance windows.

## Testing

The down and back up cards were received in a real Teams channel in December 2026, using a practice entry that pointed at a closed port.

## Good to know

- Only admins can add, pause or remove systems. Every agent can see the list.
- The checks run from the help desk server, so a system can look down here while still working for people on another network. Put the server on the same network as the systems you watch.
- Addresses in the cloud metadata range (169.254.x.x) are refused so this cannot be used to read server credentials.
- Up to 100 systems can be watched. Adding, changing and removing a system is written to the audit log.
- Checks do not log in or send any data. They only ask for the page or open the port.
- This is a simple "is it answering" check. It does not replace a full monitoring tool, and it does not open a ticket by itself. Use the alert receiver for tools like that.
