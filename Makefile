.PHONY: kanban
kanban:
	uv run python parliament-kanban/main.py

.PHONY: states
states:
	cd parliament-kanban && uv run python -m states

.PHONY: budget
budget:
	uv run python budget-daisy/generate_data.py

.PHONY: reports
reports:
	cd report-search && uv run python -m harvest --workers 8
	cd report-search && uv run python -m harvest.extract --workers 6

.PHONY: history-chart
history-chart:
	uv run python history-chart/build_data.py

.PHONY: build
build:
	BUNDLE_PATH=~/.cache/vibe-of-the-thing-bundle bundle install --quiet
	BUNDLE_PATH=~/.cache/vibe-of-the-thing-bundle bundle exec jekyll serve -H 0.0.0.0 -P 8080

.PHONY: search-site
search-site:
	BUNDLE_PATH=~/.cache/vibe-of-the-thing-bundle bundle exec jekyll build
	uv run python report-search/build_pages.py _site
	npx pagefind --site _site --glob "report-search/reports/*.html"
	@echo "Serve it with: python3 -m http.server -d _site 8080"

.PHONY: lint
lint:
	npm install --no-audit --no-fund --silent
	npm run lint

.PHONY: format
format:
	isort .
	ruff format
	npm run lint:fix

.PHONY: clean
clean:
	rm -rf _site/
	rm -rf .venv/
	rm -rf **/.ruff_cache/
	rm -rf **/__pycache__/
	rm -rf .sass-cache/
	rm -rf .jekyll-cache/
	rm -rf .jekyll-metadata
	rm -rf .bundle/
	rm -rf vendor/
	rm -f Gemfile.lock
	rm -f *.pyc
	rm -f _data/bills.yml.tmp
	rm -f uv.lock
