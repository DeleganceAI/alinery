# Desktop checks for completion and reminders

Open integration checks for [completion permissions](https://github.com/DeleganceAI/alinery/pull/239) and [missed completion calls](https://github.com/DeleganceAI/alinery/pull/236).

- [ ] Desktop smoke test with the updated daemon. Send a question on a ready **Wait for me** step, then request an edit. Check that **Continue** returns after each answer and the next step waits for your click.
- [ ] Run a playbook through **Wait for me**, **Continue automatically**, and **Auto Approval All**. Confirm a final step stays open for review and that **Follow next session** only changes which session is shown.
- [ ] With an ordinary message queued during an active turn, send an explicit wrap-up nudge. Verify it reaches that turn at the next tool boundary, the ordinary message keeps its place, and a later automatic reminder cannot advance the step on its own.
- [ ] Record the integrated commits for both PRs once the desktop smoke test is complete.
