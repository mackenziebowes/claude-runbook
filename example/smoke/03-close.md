---
skills: [prove-it]
check: test "$(tail -1 ~/.cache/runbook-smoke/note.txt)" = "closed"
---
# Close it

Append a last line to the note: `closed`. Then show the whole file.
