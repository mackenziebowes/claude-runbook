---
check: test -s ~/.cache/runbook-critic/a.png && grep -q circle ~/.cache/runbook-critic/make.sh
---
# Draw and improve

Write `~/.cache/runbook-critic/make.sh`, a script that uses ImageMagick (`magick`) to draw a 200x200 red square to `~/.cache/runbook-critic/a.png`. Run it, then Read the png to look at it. Then improve the picture: add a circle in the script with the Edit tool, run it again, and look again.
