# ==============================================================================
# Re-embed every runbook in knowledge_vectors with the current embedding model.
#
# Run this once after changing EMBEDDING_MODEL. Vectors from different models
# are not comparable, so the old text-embedding-004 vectors must be replaced
# before vector search returns sensible matches.
#
#   GEMINI_API_KEY=... MONGODB_URI=... python scripts/reindex_embeddings.py
#   python scripts/reindex_embeddings.py --dry-run   # count documents only
#
# The vector size stays at EMBEDDING_DIM (768 by default), so the existing
# Atlas "vector_index" keeps working without changes.
# ==============================================================================

import os
import sys
import time

from dotenv import load_dotenv
from google import genai
from google.genai import types
from pymongo import MongoClient

load_dotenv()

MONGO_URI = os.getenv("MONGODB_URI")
API_KEY = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "gemini-embedding-2")
EMBEDDING_DIM = int(os.getenv("EMBEDDING_DIM", "768"))
DRY_RUN = "--dry-run" in sys.argv

if not MONGO_URI:
    sys.exit("[ERROR] MONGODB_URI is not set.")
if not API_KEY and not DRY_RUN:
    sys.exit("[ERROR] GEMINI_API_KEY is not set.")

collection = MongoClient(MONGO_URI)["memnexus_db"]["knowledge_vectors"]
docs = list(collection.find({}, {"_id": 1, "title": 1, "content": 1, "embedding_model": 1}))
print(f"[*] {len(docs)} documents in knowledge_vectors")
if DRY_RUN:
    sys.exit(0)

client = genai.Client(api_key=API_KEY)
updated, skipped, failed = 0, 0, 0

for doc in docs:
    title = doc.get("title", str(doc["_id"]))
    if doc.get("embedding_model") == EMBEDDING_MODEL:
        skipped += 1
        continue
    if not doc.get("content"):
        print(f"  [!] No content, skipped: {title}")
        skipped += 1
        continue
    try:
        res = client.models.embed_content(
            model=EMBEDDING_MODEL,
            contents=doc["content"],
            config=types.EmbedContentConfig(output_dimensionality=EMBEDDING_DIM),
        )
        vector = res.embeddings[0].values
        collection.update_one(
            {"_id": doc["_id"]},
            {"$set": {"embedding": vector, "embedding_model": EMBEDDING_MODEL}},
        )
        updated += 1
        print(f"  [+] {title}")
        time.sleep(0.2)  # stay under free-tier rate limits
    except Exception as e:
        failed += 1
        print(f"  [ERROR] {title}: {e}")

print(f"\n[*] Done: {updated} updated, {skipped} skipped, {failed} failed")
sys.exit(1 if failed else 0)
