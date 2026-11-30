-- Une vue est une requête enregistrée sous un nom : on la lit comme une table.
-- Un commentaire supprimé (deleted_at rempli, § 3.4) n'est jamais compté ni affiché.
CREATE VIEW visible_comments AS
SELECT *
FROM comments
WHERE deleted_at IS NULL;