# 01 · Ground rules

1. **Local and read-only.** Vitals only reads the agents' logs. It never writes to them, never changes agent settings, never runs the agent.
2. **Nothing leaves the machine.** No network calls at all.
3. **No verdict without enough data.** Every comparison has a minimum number of sessions on each side. Below it, the answer is "not enough data yet".
4. **Show the spread.** A signal is shown with its usual range, not as a single number. A flag says how far outside the range it is.
5. **Like with like.** Sessions are compared only within the same agent, and the report says when the model, version or effort level differs between the two sides.
6. **Workload is a suspect too.** A change in what you worked on can look like a change in the agent. A flag is shown with how much of the change holds within the same projects.
7. **Plain signals.** Each signal is a count or ratio anyone can recompute from the log. Phrase lists are public and in the repo.
8. **Shared output is numbers only.** `budgie vitals card` and anything meant to be shared never include prompts, code, file names, project names or paths.
9. **Light on the machine.** Session logs can be hundreds of megabytes. Files are streamed, results are cached per file, and only new lines are read on the next run.
10. **Never overclaim.** The docs and the README say what each signal can and can't tell you.
