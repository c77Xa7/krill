"""Print the OpenAPI schema for the TypeScript client: `python -m app.openapi > openapi.json`."""

import json

from app.main import create_app

if __name__ == "__main__":
    print(json.dumps(create_app().openapi(), indent=2))
