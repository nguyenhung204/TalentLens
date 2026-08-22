/**
 * Renders a JSON-LD structured-data script tag. Server Component (no
 * 'use client') since the payload is static per-request and needs no
 * interactivity — keeps it out of the client bundle.
 */
export function JsonLd({ data }: { data: object }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  );
}
