# ♥ BARODA MESSENGER — rapport final

## 1. Erreurs trouvées
- **Faille grave** : tout compte connecté pouvait s'ajouter à une conversation dont il connaissait l'identifiant, et la lire.
- Réactions : table absente de la base.
- Push : aucun abonnement côté application et aucun envoi ; `send-push` incompatible avec la base.
- Inscription : l'identifiant choisi était ignoré ; deux e-mails au même préfixe faisaient échouer l'inscription.
- Fonctions sensibles appelables sans connexion.
- Mot de passe oublié : pas d'écran de retour.
- Vocaux : pas de reprise ni de préécoute ; la lecture pouvait être coupée par un rafraîchissement.
- Pas de modification/suppression, archivage, épinglage, contacts, ni envoi de vidéos ou documents Office.

## 2. Corrections
Tous les points ci-dessus sont corrigés dans le code ou la base. La sourdine est désormais un bouton sur chaque discussion (elle remplace l'ancien champ de saisie d'identifiants, sans effet).

## 3. Fichiers
Modifiés : app.js, index.html, style.css, sw.js, manifest.json, README.md.
Créés : assets/icon-192.png, assets/icon-512.png, supabase/functions/smooth-processor/index.ts, supabase/migrations/20261229000000_finalisation.sql, tools/vapid.html, package.json, capacitor.config.json, .github/workflows/android.yml.
config.js : inchangé.

## 4. Supabase
Déjà fait : 2 migrations (sans suppression de données), fonction `smooth-processor` v14, limite de 10 Mo pour les vocaux.
À faire par vous :
- Secrets VAPID (Edge Functions > Secrets). S'ils existent déjà et sont valides, ne les changez pas.
- Authentication > URL Configuration : Site URL et Redirect URL = https://tounggang7.github.io/LOVE-Messenger/

## 5. Réellement testé
- Base (données de test annulées) : envoi, modification, suppression, groupe à 3, réaction, contact, épinglage, sourdine, accusé de lecture, droit d'envoi vocal ; intrusion et lecture par un tiers bloquées.
- Interface dans un navigateur avec un serveur **simulé** et un micro simulé : liste, épinglage, envoi texte, modification, suppression, pause, préécoute, envoi vocal, PDF, ajout de contact, page paramètres.

## 6. Non testé
Inscription, connexion, profil et photo, temps réel entre deux comptes, envoi réel de fichiers et de vocaux, présence, saisie, mot de passe oublié, notifications push, installation sur Android 14, compilation de l'APK. La fonction `smooth-processor` v14 est déployée mais n'a pas été appelée.

## 7. Étapes restantes
1. Publier les fichiers (ou connecter GitHub pour que je le fasse).
2. Vérifier les secrets VAPID et les URL d'authentification.
3. Sur les 2 téléphones : ouvrir le lien dans Chrome > menu > Installer l'application, puis Paramètres > Notifications push > Enregistrer.
4. Faire les tests de la section 6.

## Limites connues
- Le fichier d'un message supprimé reste dans le stockage.
- Les canaux « présence » et « écrit… » ne sont pas privés.
- La table vide `Profiles` (majuscule) est inutile ; non supprimée.
- Protection contre les mots de passe divulgués désactivée dans Supabase.

## 8. Application
https://tounggang7.github.io/LOVE-Messenger/ (ancienne version tant que les fichiers ne sont pas publiés)

## 9. APK
Aucun APK compilé : pas de SDK Android dans mon environnement. Un workflow GitHub est fourni, non testé.
