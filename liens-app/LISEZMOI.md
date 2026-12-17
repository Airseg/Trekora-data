# Liens qui ouvrent l'app directement (universal links iOS, app links Android)

Aujourd'hui, un lien partagé (`https://airseg.github.io/Trekora-data/r.html?id=…`) ouvre une page web
qui relance l'app avec `trekora://rando/<id>`. Pour que le lien ouvre l'app **sans passer par la page**,
iOS et Android vérifient deux fichiers posés **à la racine** du domaine `airseg.github.io`
(pas dans `/Trekora-data/`). Il faut donc, une seule fois et gratuitement :

1. Créer sur GitHub un dépôt public nommé exactement `Airseg.github.io` (GitHub Pages, branche main).
2. Y copier les deux fichiers de ce dossier dans un dossier `.well-known/`, plus un fichier vide `.nojekyll`
   à la racine (sinon GitHub Pages ignore les dossiers qui commencent par un point).
3. Remplacer les valeurs à compléter :
   - `apple-app-site-association` : `EQUIPE` = Team ID Apple (compte développeur, 10 caractères).
   - `assetlinks.json` : empreinte SHA-256 du certificat Android (`eas credentials`, ou Play Console
     > Intégrité de l'app après publication).
4. Faire un nouveau build EAS (la config est déjà dans `app.json` : `associatedDomains` et `intentFilters`).

Les pages actuelles (`/Trekora-data/...`) ne changent pas.
