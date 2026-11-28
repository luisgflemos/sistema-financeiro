"""Uma sugestão guardada não pode continuar usando um ensinamento desativado."""

MEMORY_IS_CURRENT = """
NOT EXISTS (
 SELECT 1 FROM jsonb_array_elements(COALESCE(s.payload->'knowledge_sources','[]'::jsonb)) source
 LEFT JOIN fin_knowledge knowledge ON knowledge.id::text=source->>'id'
   AND knowledge.organization_id=s.organization_id
 WHERE knowledge.id IS NULL OR NOT knowledge.enabled
)
"""
