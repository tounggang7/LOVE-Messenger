# LOVE Messenger

Application de messagerie web LOVE Messenger. Les discussions privées et de groupe, les pièces jointes, les messages vocaux, la présence en ligne et les accusés de lecture utilisent Supabase. Les réactions aux messages sont disponibles après application de la migration ci-dessous.

`config.js` contient uniquement l’URL Supabase et la clé publishable/anon, destinée au client. Ne placez jamais de clé `service_role`, de clé privée VAPID ou d’autre secret dans ce fichier. Le manifeste et le service worker préparent l’installation PWA sur les navigateurs compatibles.

## Activer les réactions

Dans le tableau de bord Supabase du projet, exécutez `supabase/migrations/20261227000000_message_reactions.sql` dans l’éditeur SQL. Cette migration crée la table des réactions, ses règles RLS limitées aux membres d’une discussion et son flux temps réel. Elle suppose que les tables `messages` et `conversation_members` utilisées par l’application existent déjà.

## Initialiser complètement le backend

Pour créer toutes les tables, fonctions RPC, buckets Storage, règles RLS et inscriptions au temps réel nécessaires à LOVE Messenger, exécutez `supabase/migrations/20261228000000_complete_love_messenger.sql` dans l’éditeur SQL du projet Supabase. Cette migration peut être relancée sans recréer les objets existants.

Les groupes nécessitent les RPC Supabase `create_group_conversation` et `create_private_conversation`. Les pièces jointes utilisent les buckets Storage `chat-media` et `voice-messages`; les politiques Storage doivent autoriser les membres concernés à téléverser et lire leurs fichiers. Les accusés de lecture nécessitent la table `message_reads`.

Publiez tous les fichiers du dépôt à la racine du site GitHub Pages, puis ouvrez l’application via HTTPS (les service workers ne fonctionnent pas depuis `file://`). Pour générer une application APK native Capacitor, cette configuration PWA ne remplace pas encore le projet Android ni les permissions natives.