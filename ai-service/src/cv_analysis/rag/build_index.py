"""Build FAISS index from knowledge base markdown files.

Run this script once to create the vector index:
    python -m src.cv_analysis.rag.build_index

The index is saved to src/cv_analysis/rag/data/faiss_index/
and should be committed to the repository for deployment.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document
from langchain_huggingface import HuggingFaceEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

DATA_DIR = Path(__file__).parent / "data"
INDEX_DIR = DATA_DIR / "faiss_index"
EMBEDDING_MODEL = "all-MiniLM-L6-v2"


def load_markdown_documents() -> list[Document]:
    """Load all markdown files from the data directory into Documents."""
    documents: list[Document] = []
    md_files = list(DATA_DIR.glob("*.md"))

    if not md_files:
        raise FileNotFoundError(f"No markdown files found in {DATA_DIR}")

    for md_path in md_files:
        content = md_path.read_text(encoding="utf-8")
        documents.append(
            Document(
                page_content=content,
                metadata={
                    "source": md_path.name,
                    "category": _infer_category(md_path.name),
                },
            )
        )
        logger.info(f"Loaded: {md_path.name} ({len(content)} chars)")

    return documents


def _infer_category(filename: str) -> str:
    """Infer document category from filename for metadata filtering."""
    category_map = {
        "ats_standards": "ats_rules",
        "action_verbs": "writing_quality",
        "role_requirements": "role_expectations",
        "scoring_rubrics": "scoring",
        "common_mistakes": "mistakes",
        "keyword_taxonomy": "keywords",
        "vietnamese_it_resume": "vietnamese_market",
    }
    stem = Path(filename).stem
    return category_map.get(stem, "general")


def build_index() -> None:
    """Build FAISS index from knowledge base documents."""
    logger.info("Loading markdown documents...")
    documents = load_markdown_documents()
    logger.info(f"Loaded {len(documents)} documents")

    # Split into chunks optimized for retrieval
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=800,
        chunk_overlap=100,
        separators=["\n## ", "\n### ", "\n\n", "\n", ". ", " "],
    )
    chunks = splitter.split_documents(documents)
    logger.info(f"Split into {len(chunks)} chunks")

    # Create embeddings
    logger.info(f"Creating embeddings with {EMBEDDING_MODEL}...")
    embeddings = HuggingFaceEmbeddings(
        model_name=EMBEDDING_MODEL,
        model_kwargs={"device": "cpu"},
        encode_kwargs={"normalize_embeddings": True},
    )

    # Build FAISS index
    logger.info("Building FAISS index...")
    vectorstore = FAISS.from_documents(chunks, embeddings)

    # Save index
    INDEX_DIR.mkdir(parents=True, exist_ok=True)
    vectorstore.save_local(str(INDEX_DIR))
    logger.info(f"Index saved to {INDEX_DIR}")
    logger.info(f"Total chunks indexed: {len(chunks)}")


if __name__ == "__main__":
    build_index()
