# Vibe of the Thing

A collection of interactive tools for exploring Australian federal government data.

## Tools

| Tool | Description | Key Features |
| - | - | - |
| **Budget Daisy** | Interactive circular/sunburst visualisation of Australian federal budgets and revenues, inspired by DaisyDisk | • Interactive sunburst chart with drill-down<br>• Year comparison & trend analysis<br>• Search & filter across categories<br>• Budget vs actual spending |
| **Parliament Kanban** | Kanban board view of all bills in the current parliament | • Visual bill tracking<br>• Status updates<br>• Legislative progress monitoring |
| **When Talk** | Estimate when speakers will get their turn in Federal Parliament debates | • Live debate tracking<br>• Speaker timeline visualisation<br>• Bill matching<br>• Shareable links |
| **Report Search** | Search the recommendations extracted from Australian think tank reports | • Pagefind search over recommendations, loading only the index chunks a search needs<br>• Filter by topic, organisation, document kind and year, with live counts<br>• Results grouped by report, with highlighted matches and links to the right page<br>• Search and filters kept in the URL |
| **Preference Flows** | Build election preference-flow scenarios with IRV/STV counting | • Custom candidates and ballot weights<br>• Adjustable seat count and Droop quota<br>• Round-by-round alluvial transfer diagram |
| **History Chart** | Australian history on one time axis | • Lanes for monarchs, Governors-General, PMs, premiers and chief ministers in their parties' colours, numbered federal elections, wars and events, with dates, details and portraits on hover; click anything to open its Wikipedia article<br>• Graphs of population, health, the economy and the budget<br>• Deep time, First Fleet or Federation views, zoom, share links, SVG and PNG export |

### Data Sources

- [Parliamentary Budget Office Historical Fiscal Data](https://www.pbo.gov.au/publications-and-data/data-and-tools/data-portal/historical-fiscal-data)
- [Parliament of Australia](https://www.aph.gov.au)
- [Open Australia](https://openaustralia.org.au)
- [Australian Bureau of Statistics](https://www.abs.gov.au) (Data API and Historical Population, 2021)
- Wikipedia lists of prime ministers, Governors-General, premiers and federal elections
- Think tank websites (Grattan Institute, Lowy Institute, Per Capita, Superpower Institute, etc.)

## Make Targets

| Target | Description |
| - | - |
| `make build` | Build and serve the Jekyll site locally at `http://0.0.0.0:8080/` (uses the `github-pages` gem, same as the live site) |
| `make kanban` | Generate data for Parliament Kanban |
| `make budget` | Generate data for Budget Daisy |
| `make history-chart` | Rebuild History Chart's office, election and statistics data (events in `history-chart/data/history.json` are written by hand) |
| `make reports` | Download and convert think tank reports to searchable YAML |
| `make lint` | Lint every tool's script with ESLint |
| `make format` | Format code using isort, ruff, and eslint |
| `make clean` | Remove all generated files, caches, and dependencies |

## Technologies

- Jekyll for static site generation
- D3.js for data visualisation
- SCSS for styling

