# Prompt history

This project was built with AI-assisted coding, using Claude (Anthropic) as the coding assistant.
I set the goal, picked the use case, and reviewed the design and the result. Claude wrote the code,
tests and docs, and ran them locally. Below are the prompts, in order.

## 1. My prompts

> ok I have been working on Claude on a position with CloudFlare - how can i let you access it so that we get to work on a required app

> i do not have a cloudflare account

The assistant first proposed a "Change Readiness Assistant" (a go/no-go review for production changes) and
started building it. I paused it and picked a different use case from my list of ideas:

> pause for now please

> ok, so go to the first point then - program status tracking and updates

> so we don't need a working app ?

> can we do that so that I can see it working

After the first version was on GitHub, I tried it and asked for changes:

> how can i run it locally ?

> ok give me valid status I can use to test

> can we add a field to show who is populating the updates ? Or is this linked to whoever is signed to the app ?

> Ok - i need to include some changes. 1. in the milestones, include the name, the team/item included in the project, so that the output is more descriptive 2. the report should have a summary of the status of each component followed by an overall summary with regards to where we stand with respect to the original plan

> I want the name and the team and what everyone is assigned to to be automatically populated in the status update table next to it

> this is what shows - it doesn't understand mid december

(With a screenshot of offline mode asking for the due date again after "mid december".)

> how can we make a better version ? it looks dull and doesnt give a lot of information

> i want the dashboard to update as i enter chat updates - this doesn't seem to happen

> i want to be able to click on those and see them

(With a screenshot of the eight key-number tiles.)

> teh network update being ahead of schedule is marked as DONE instead of AHEAD OF SCHEDULE - i need this corrected

(With a screenshot of the milestone table.)

> but i don't want the chat updates to follow a special syntax, it should be smart enought to undeerstand and update the status

> there is a deployment error

(With a screenshot of the failed builds in the Cloudflare dashboard.)

> cf-ai-program-status.sahar-elgamal.workers.dev

After the app was live, I asked the assistant to test it with the real model and fix what it got wrong.

> I need to change the name from EU edge capacity expansion (demo) to Europe Edge Capacity Expansion (upper case all words)

> ok - i want the report to be properly formatted and available to download as a PDF ?

## 2. Task brief given to the coding assistant

From the job posting's optional assignment:

> Build a type of AI-powered application on Cloudflare. An AI-powered application should include the following components:
> LLM (recommend using Llama 3.3 on Workers AI), or an external LLM of your choice;
> Workflow / coordination (recommend using Workflows, Workers or Durable Objects);
> User input via chat or voice (recommend using Pages or Realtime);
> Memory or state.
> AI-assisted coding is encouraged, but you have to submit prompt history.

The brief for the Program Status Agent:

> Build a Program Status Agent. It ties to the posting lines "Build automations and AI agents to handle routine
> program administration at scale" and "rigorous human-in-the-loop review of AI output". Team members send status
> updates in chat; the agent keeps per-program state (milestones, risks, dependencies, owners) in memory, asks
> follow-ups when an update is vague, and on demand or on a schedule drafts an executive weekly status report that a
> human approves before it is final. Use Workers AI (Llama 3.3), Durable Objects for state, a Workflow for the
> report-and-approve step, and a chat UI. Keep it simple enough to explain each part in an interview. Include a
> README and this PROMPTS.md. Test what can be tested locally.

## 3. Design decisions made while building

These were the assistant's proposals, kept in the final code:

- One Durable Object per program, using its built-in SQLite database for chat, tracker items and reports.
- The LLM extracts structured changes with Workers AI JSON mode; all model output is validated before it is stored.
- Red / amber / green health is computed by fixed rules (`src/status.ts`), not by the LLM, so it can be audited.
- The weekly report is a Workflow: load, score, draft (LLM call retried on failure), save, then `waitForEvent`
  for a named reviewer. A reviewer's edits replace the draft in the final report.
- A Durable Object alarm drafts the report every Monday at 9 AM Pacific when the schedule is on.
- An offline mode (`npm run dev:offline`) swaps the LLM for keyword rules, so the app runs and can be tested with no Cloudflare account.
- Plain HTML and JavaScript for the UI, with no build step, to keep the project small and readable.
- Every update records who posted it ("Posting as"), and every tracker item shows who last changed it.
- Each milestone belongs to a component (team or workstream) and keeps its original plan date, set once from
  its first due date and never moved. The same health rules run per component, and a plan comparison counts
  slipped milestones, the largest slip and how far the end date has moved. The report is ordered: status by
  component, then the overall position against the original plan.
- A status updates table beside the chat shows each update's poster, team and assignments, worked out from the
  tracker rather than typed in. An update that names no team is filed under the poster's team.
- The screen became a program dashboard: overall health and its reasons, key numbers, a card per component,
  a timeline of original against current dates, risks by severity, dependencies, recent updates and the report,
  with the chat beside it. A demo program, seeded without calling the LLM, fills it on the first visit.
- After each chat update the dashboard shows what changed and highlights it. Offline mode matches an update to
  the tracker item it names, so "FRA rack install is done" changes that milestone instead of adding a new one.
- Milestones can be "ahead" of plan. "Will be completed", "due to finish" or "not done yet" never mark a milestone done.
- Testing on the live app showed the model sometimes changes an item without copying its id, writes a date in words,
  or mentions a risk in its reply without returning it. `reconcileTurn` checks the model's output against the tracker
  before it is stored: it matches changes to existing items by id or name, turns written dates into real dates, and
  records a risk the update raises ("worried customs could add a week") if the model left it out.
- The first live report called a finished milestone "on track" and an ahead one "completed". The report prompt now lists each
  component's milestones grouped by current status and says that status overrides older updates and notes.
- The model moved a date later but left the milestone "on track". A later date now counts as a slip and marks the
  milestone at risk, unless the writer says it is still on track. When the model gives no new note for a changed
  milestone, the writer's own words become its note, so the tracker never shows an outdated one.
  The chat reply is checked too, so a slip is never described as ahead of plan.
- The report is shown as a formatted document and can be downloaded as a PDF. The model still writes plain text,
  so a reviewer can edit it in a text box; `parseReport` turns that text into headings, coloured component
  labels and bullets for the screen and the PDF. The report prompt asks for each heading on its own line ending
  in a colon, bullets starting with "- " and no markdown. The PDF is built inside the Worker with pdf-lib, so it
  needs no headless browser, paid service or API key, and each report keeps a snapshot of the tracker so its PDF
  shows the milestones, risks and dependencies as they were when it was drafted.

## 4. Prompts the app sends to the LLM at runtime

Both live in `src/llm.ts`:

- `turnSystemPrompt`: turns one status update into tracker changes and decides whether to ask a follow-up question.
- `reportPrompt`: writes the weekly executive report from the tracker, this week's updates, the rule-based health colours (overall and per component) and the computed comparison with the original plan.
