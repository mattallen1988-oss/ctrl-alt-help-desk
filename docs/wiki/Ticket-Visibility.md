# Ticket visibility and the CJIS lock

By default every agent can see every ticket. This page covers the optional rules that limit that. They are off until an administrator turns them on in Settings, Visibility.

![Visibility settings](images/visibility.png)

## What the rules do

1. Restricted teams. Tick a team and its tickets are visible only to that team's members, the person the ticket is assigned to, and administrators.
2. CJIS lock. Tickets marked with the CJIS flag are visible only to the people you list as cleared, and to administrators. Only cleared people can change the flag or open the CJIS report.
3. Administrators always see everything.

## Where a hidden ticket stays hidden

A person who cannot see a ticket gets "not found" when they open it, and it is left out of these places: ticket lists and search, queue counts, related tickets, the weekly review, major incidents, legal holds, problem lists, the wallboard subject line, the manager dashboard oldest list, the tickets CSV export, handoff snapshots, and scheduled report emails.

A ticket cannot be assigned to someone who is not allowed to see it. Automatic assignment skips people outside a restricted team.

Alerts for a ticket under the CJIS lock (Teams cards, browser alerts, paging text, and rule and SLA emails) say "Restricted ticket" in place of the subject. Unassigned ticket alerts go only to people who can see the ticket. A Teams status lookup of a hidden ticket says it is restricted.

## Set it up

1. Open Settings, then Visibility.
2. Turn on "Turn on ticket visibility rules".
3. Tick the teams to restrict. Team members come from Settings, Support teams.
4. To use the CJIS lock, turn it on and tick the people who are cleared.
5. Select Save visibility.
6. Sign in as an agent who is not in the team and confirm the ticket no longer shows up.

## Limits to know about

- This hides tickets inside the app. It is not a CJIS certification and it does not replace your agency's own policy, training or audit.
- Administrators bypass every rule. Keep the administrator list short.
- The database and its encryption key live on the same server, so anyone with server access can read the data.
- The API key route used by outside tools is not filtered by these rules. Do not hand an API key to a system that should not see restricted tickets.
- Attachments follow the ticket. Ticket subjects inside an exported backup are not filtered.
