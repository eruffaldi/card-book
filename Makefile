IMAGE = raccoglitore-carte
.PHONY: test dev build catalog clean

test:
	docker build --target test -t $(IMAGE):test .

# http://localhost:3000 (la fotocamera funziona su localhost)
dev:
	docker build --target dev -t $(IMAGE):dev .
	docker run --rm -it -v "$(CURDIR)/src:/app/src" -p 3000:3000 $(IMAGE):dev

# Se un test fallisce la build si ferma
build:
	docker build --target builder --build-arg SUPABASE_URL="$(SUPABASE_URL)" --build-arg SUPABASE_KEY="$(SUPABASE_KEY)" -t $(IMAGE):build .
	mkdir -p dist
	docker run --rm -v "$(CURDIR)/dist:/out" $(IMAGE):build

# Aggiorna il catalogo: make catalog DB=/percorso/cards-database
catalog:
	docker build --target base -t $(IMAGE):base .
	docker run --rm -v "$(DB):/db:ro" -v "$(CURDIR)/src:/app/src" $(IMAGE):base npx tsx scripts/catalog.ts /db

clean:
	rm -rf dist node_modules
	-docker rmi -f $(IMAGE):test $(IMAGE):dev $(IMAGE):build $(IMAGE):base
