# Gantt and Budgets

## Project timelines

Open a project, then the Tasks section, then the Timeline tab. Each task has a start, an end, percent done and an optional "starts after" task.

![Project timeline](images/gantt-project-timeline.png)

- Drag a bar to move it, drag an end to resize it. Keyboard: focus a bar and use the arrow keys, Shift resizes the end.
- Moving a task pushes unfinished dependents later. A private schedule update and a Teams card are posted.
- Tasks that start tomorrow or are overdue alert Teams and email the assignee when mail is enabled.

After a bar is dragged, its dependents shift and the project progress follows the percent done of each task.

![Timeline after dragging a bar](images/gantt-dragged.png)

On a phone the chart scrolls sideways and the task names stay on the left.

![Timeline on a phone](images/gantt-mobile.png)

## Portfolio timeline

Projects, then the Timeline tab. Filter by owner and department. Visible to technicians and admins only. Requesters see a read-only bar on their own project.

![Portfolio timeline](images/gantt-portfolio.png)

## Budgets

Budgets, then pick a fiscal year. Plan per department and category (hardware, software, services, labor, other). The year starts July 1 by default and admins can change it.

![Budgets](images/budgets.png)

- Spent is ticket costs plus labor at the configured hourly rate. Committed is approved purchases that do not yet have a real cost recorded.
- An over-budget purchase shows a warning on the approval and never blocks it.
- At 80 percent and again over 100 percent, Teams gets a card and an email is sent (see Alert emails below).
- CSV export is on the page.

On a phone the totals stack and the department table scrolls sideways.

![Budgets on a phone](images/budgets-mobile.png)

### Setting up

1. Open Budgets and, as an admin, check the fiscal year start month.
2. Expand a department and type the planned dollars per category. Entering 0 removes the line.
3. Set a project budget from the project dialog (Budget panel).
4. When staff add a cost on a ticket, they pick a category (hardware, software, services, other).

## Purchase categories and netting

Each purchase approval asks for one extra choice, the budget category (hardware, software, services or other). The approved amount then counts in that category line for the department and for any linked project.

![Request purchase approval with a budget category](images/budget-purchase-category.png)

The warning shown to the approver now checks the category line as well as the department total. It still only warns.

![Approval warning on a ticket](images/budget-category-warning.png)

When staff record the real cost on the ticket in the same category, the approved amount is released and only the real cost counts. In the example below, a $6,000 hardware approval with $649 already recorded shows $649 spent and $5,351 committed, not $6,649 of commitments on top of the cost.

![Committed amount netted against recorded cost](images/budget-netting-alerts.png)

## Alert emails

On the Budgets page, admins can enter one or more email addresses (comma separated). At 80 percent and again over 100 percent of a department or project budget, those addresses get an email as well as the Teams card. Leave the field blank to email every active admin. The project owner is added for project budgets. Email needs Microsoft 365 mail sending to be set up under Settings.

## Demo

A live demo with sample data is at https://ctrl-alt-merch.pplx.app. It has no live Snipe-IT, Teams or Microsoft connections, and its data may reset when it is republished.

## Limits

- Finish-to-start dependencies only. No critical path, baselines or resource leveling.
- Netting is per ticket and category. A cost recorded under a different category than the approval does not release it.
- Purchases approved before this version count as "other".
- Forecast is a run rate, shown after 14 days.
- Alert emails go to the saved addresses only, not to individual department heads.

- Baselines: open a project, Timeline tab, and choose **Save baseline** to keep a copy of today's plan. Each task then shows a thin dark bar under it for its planned dates, and a line says how many tasks are behind plan, the worst slip in days, whether the target date moved, and how many tasks were added or removed since. **Reset baseline to now** replaces it with the current plan, and **Remove baseline** deletes it. Each project has one baseline. Saving, resetting and removing are written to the audit log and posted as internal project updates, never shown to the requester. Tasks without dates are not saved, and the project Timeline across all projects does not show baselines.
