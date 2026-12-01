# Gantt and Budgets

## Project timelines

Open a project, then the Tasks section, then the Timeline tab. Each task has a start, an end, percent done and an optional "starts after" task.

![Project timeline](images/gantt-project-timeline.png)

- Drag a bar to move it, drag an end to resize it. Keyboard: focus a bar and use the arrow keys, Shift resizes the end.
- Moving a task pushes unfinished dependents later. A private schedule update and a Teams card are posted.
- Tasks that start tomorrow or are overdue alert Teams and email the assignee when mail is enabled.

## Portfolio timeline

Projects, then the Timeline tab. Filter by owner and department. Visible to technicians and admins only. Requesters see a read-only bar on their own project.

![Portfolio timeline](images/gantt-portfolio.png)

## Budgets

Budgets, then pick a fiscal year. Plan per department and category (hardware, software, services, labor, other). The year starts July 1 by default and admins can change it.

![Budgets](images/budgets.png)

- Spent is ticket costs plus labor at the configured hourly rate. Committed is approved purchases.
- An over-budget purchase shows a warning on the approval and never blocks it.
- Teams gets a card at 80 percent and over 100 percent.
- CSV export is on the page.

## Limits

- Finish-to-start dependencies only. No critical path, baselines or resource leveling.
- Approved purchases count under "other".
- Spent and committed can double count if the real cost is also recorded on the ticket.
- Forecast is a run rate, shown after 14 days.
