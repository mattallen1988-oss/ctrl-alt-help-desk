# Workflows

![Workflow templates](images/workflows.png)

A workflow is a checklist of steps, each owned by a support team, attached to one ticket. Two templates are created on first start: **Employee onboarding** and **Employee offboarding**.

## Run a workflow

1. Open a ticket and pick a template under **Workflow**, then choose **Start workflow**.
2. Steps are grouped in stages. Stage 2 opens only when stage 1 is complete.
3. Each team sees its steps under **Team tasks**. Claim a step, do the work, and complete it. Skip a step only with a reason, for example "Role does not use GIS".
4. When every step is done, the ticket resolves automatically.

## Edit templates (admin)

Open **Work and planning > Workflows** and choose **Edit** on a template, or **New workflow** to build one. Give each step a title, a team and short instructions, and set its stage.

## Teams alerts

When a step becomes ready, the help desk posts a card to the owning team's channel. Add a channel webhook per team under **Settings > Microsoft Teams**. Teams without one use the main channel.
## Onboarding and offboarding checklists

The built-in "Employee onboarding" and "Employee offboarding" workflows now collect the person and the dates.

1. Start the workflow from New ticket, from an open ticket, or from the staff portal.
2. Fill in employee name, first day (onboarding) or last day (offboarding), and supervisor. Offboarding also asks for the employee email.
3. Each task gets a due date counted from that day. Templates set the offset per step ("Due, days from first/last day") and a Type of onboarding or offboarding.
4. Overdue tasks are flagged, and the Team tasks page has a "Coming up" panel listing running checklists, soonest first.
5. Offboarding adds a "Return list" note with Snipe-IT assets assigned to that email and access register grants, or says Snipe-IT is not connected.

Starting a workflow through the API without person details still works.

