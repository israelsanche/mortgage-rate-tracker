# Mortgage Rate Tracker

A dashboard and embeddable widget that summarize the mortgage rates large US lenders publish on their own websites, refreshed automatically several times a day with GitHub Actions and hosted free on GitHub Pages.

* Dashboard: https://israelsanche.github.io/mortgage-rate-tracker/
* Widget: https://israelsanche.github.io/mortgage-rate-tracker/widget.html
* Setup, embedding, schedule and maintenance: see [INSTRUCTIONS.md](INSTRUCTIONS.md)

Rates are advertised sample rates, not offers or quotes.

```bash
npm install
npx playwright install chromium
npm test          # checks the page readers against saved lender pages
npm run scrape    # collects fresh rates into docs/data/
npm run preview   # serves docs/ locally
```
