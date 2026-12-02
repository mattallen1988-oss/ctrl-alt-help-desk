# Import from ITarian

Bring existing tickets into the help desk from a CSV export. Only admins can do this, under **Settings > Import**.

## Steps

1. In ITarian Service Desk, open the ticket list. Include closed tickets and the date range you need, then export to CSV. If you can choose columns, include ticket number, subject, status, priority, help topic, requester, requester email, assigned staff, created date, closed date and description.
2. In the help desk, open **Settings > Import** and choose the file.
3. Check the column matches. The help desk matches by column name, and you can change any of them. Only the subject is required.
4. Review the status and priority matches. Choose a category or agent for any value that had no match.
5. Select **Check without importing**. It shows how many tickets would be added and saves nothing.
6. Select **Import**. The whole file is saved in one step, so an error saves nothing.
7. Open the ticket list and choose **All** to see the imported tickets.

## What to expect

- Tickets keep their original created and closed dates. The description starts with the original ITarian ticket number, so you can search for it.
- No emails, Teams cards, pages or push alerts are sent, and automation rules do not run.
- SLA clocks stay off, so old tickets do not show as breached.
- Importing the same file again adds nothing. Tickets are matched by ticket number.
- Topics with no matching category become Other. Staff with no matching agent leave the ticket unassigned. The original value stays in the description.
- Slash dates are read month first unless the file contains a day above 12. Comma, semicolon and tab files work. Up to 20,000 tickets per file.

## Limits

- A ticket list export normally leaves out replies, attachments and customer records, so those are not imported. A resolution or notes column becomes one internal note.
- The import was tested with a sample file shaped like a typical export, not a real ITarian export. Always run the check step first.
- Imported tickets get new ticket numbers in the help desk.
