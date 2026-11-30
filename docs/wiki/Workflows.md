# Workflows

![Workflow templates](images/workflows.png)

A workflow is a checklist of steps, each owned by a support team, attached to one ticket. Two templates are created on first start: **Employee onboarding** and **Employee offboarding**.

## Run a workflow

1. Open a ticket and pick a template under **Workflow**, then choose **Start workflow**.
2. Steps are grouped in stages. Stage 2 opens only when stage 1 is complete.
3. Each team sees its steps under **Team tasks**. Claim a step, do the work, and complete it. Skip a step only with a reason, for example "Role does not use GIS".
4. When every step is done, the ticket resolves automatically.

## Edit templates (admin)

Open **Workspace > Workflows** and choose **Edit** on a template, or **New workflow** to build one. Give each step a title, a team and short instructions, and set its stage.

## Teams alerts

When a step becomes ready, the help desk posts a card to the owning team's channel. Add a channel webhook per team under **Settings > Microsoft Teams**. Teams without one use the main channel.
