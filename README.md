# Stock du camion

Appli de suivi du matériel du camion (PWA) : installable sur l'écran d'accueil, fonctionne hors connexion, synchronisée via Supabase (même compte que l'appli Budget).

- `index.html` : toute l'appli (articles enregistrés dans la table `budget_docs`, `coll = 'camion'`)
- `config.js` : URL et clé publique Supabase
- `supabase-camion.sql` : tables du rappel et réveil de 6h45 (à exécuter une fois)
- `rappel-fonction.ts` : fonction Supabase `camion-rappel` qui envoie la notification du matin
