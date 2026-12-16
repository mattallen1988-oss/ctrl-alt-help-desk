# SLA policies

An SLA (service level agreement) policy gives some tickets different response and resolution targets than everyone else. For example, radio and mobile data terminal problems can have a short clock that runs around the clock, while ordinary requests get a slower one.

![SLA policies in Settings](images/sla-policies.png)

## How a ticket gets its targets

1. The help desk looks at the policies from the top of the list down.
2. The first active policy whose conditions all match the ticket wins.
3. A policy can match on category, team, department and ticket type. A field left on Any matches everything.
4. A ticket that matches no policy uses the main targets in Settings, then SLA and hours. Those main targets are the same ones used before policies existed, so nothing changes until you add a policy.

Each policy has a table of hours for first response and resolution at each priority (critical, high, normal, low). Use 0 for no target. A policy can also count every hour of the day, including nights, weekends and holidays, by turning on "Count every hour of the day (24x7)". Without it, the policy follows the normal business hours and holidays.

![A ticket showing which policy it follows](images/sla-policy-ticket.png)

## Set one up

1. Sign in as an admin and open Settings, then the SLA and hours tab.
2. Scroll to SLA policies and choose Add policy. It starts with a copy of the main targets.
3. Type a name, choose what it matches (for example Category: Radio / MDT), and set the hours.
4. Choose Save.
5. Use the up and down arrows to put the most specific policy first. Order matters because the first match wins.
6. Untick Active to pause a policy without deleting it. You can have up to 20 policies.

## What happens to open tickets

- A new ticket gets its due dates from the matching policy when it is created, and the ticket page shows the policy name under Service level.
- If someone changes the category, team, department or type of a ticket, or an automation rule does, the help desk checks again. When a different policy now matches, the due dates are recalculated from the time the ticket was opened. A first response that was already given is not undone.
- Changing a policy does not rewrite the due dates of tickets that already exist. It applies to new tickets and to tickets whose details change.
- Pending status pauses the clock and resuming shifts the due date, using the policy's own clock (24x7 or business hours).

## Limits

- Only admins can add, change, reorder or delete policies. Agents can see them.
- Matching is by exact name (not case sensitive), so a policy for the category "Network" does not match "Network and Infrastructure".
- Tested with an automated test and the sample data, not yet with Town data.
