# Documentation

## How it works

- [Architecture](ARCHITECTURE.md): the main path, who may do what, the threats and the limits.
- [Agents](AGENTS.md): the four agents, and what each one may not do.
- [For engineers](ENGINEERING.md): what was tested, the commands and the setup.
- [Source layout](../src/README.md): what each folder in `src/` is responsible for.
- [Coverage](COVERAGE.md): the six jobs of an install engineer, and how far each is proven.
- [Design](design/README.md): where the look of the pages comes from.
- [Third-party notices](../THIRD-PARTY.md): the colors and icons made by others.
- Test results for each agent: [compiler](../charters/evals/results/compiler.md), [researcher](../charters/evals/results/researcher.md), [reviewer](../charters/evals/results/reviewer.md), [writer](../charters/evals/results/writer.md).

## Installing a customer

- [Salesforce setup](SALESFORCE-SETUP.md): the steps a person does once in Salesforce.
- [Send news from n8n](../examples/n8n/README.md): bring in signals over a signed webhook.
- [The install skill](../plugin/skills/install-customer/SKILL.md): the instructions Claude Code follows during an install.

What each sample customer was handed at the end:

- Fieldnote: [daily guide](../customers/fieldnote/handoff/daily-guide.md), [acceptance](../customers/fieldnote/handoff/acceptance.md), [rules report](../customers/fieldnote/handoff/rules-report.md), [questions for the founder](../customers/fieldnote/handoff/founder-questions.md), [interview](../customers/fieldnote/inputs/interview.md), [tests with a real model](../customers/fieldnote/evals/model-results.md)
- Ridgeline IT: [daily guide](../customers/ridgeline/handoff/daily-guide.md), [acceptance](../customers/ridgeline/handoff/acceptance.md), [rules report](../customers/ridgeline/handoff/rules-report.md), [questions for the founder](../customers/ridgeline/handoff/founder-questions.md), [interview](../customers/ridgeline/inputs/interview.md), [tests with a real model](../customers/ridgeline/evals/model-results.md)
- Larkspur Finance: [daily guide](../customers/larkspur/handoff/daily-guide.md), [acceptance](../customers/larkspur/handoff/acceptance.md), [rules report](../customers/larkspur/handoff/rules-report.md), [misfires](../customers/larkspur/handoff/misfires.md), [interview](../customers/larkspur/inputs/interview.md), [tests with a real model](../customers/larkspur/evals/model-results.md)

## What we learned

- [Decisions](../DECISIONS.md): what was chosen, and why.
- [Installs](../INSTALLS.md): eight installs, measured.
- [Misfires](../MISFIRES.md): what went wrong, and the test that now catches it.
- [Notes for the platform](PLATFORM-NOTES.md): what a hosted version should take over.

Decisions, Installs and Misfires are records. Some give a file's path from before `src/` was grouped by function. File names are unchanged.
