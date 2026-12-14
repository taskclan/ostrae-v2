;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.binfile.rebrand
  "Takes Penpot's name out of the built-in templates as they are cloned.

  The templates are files from Penpot's public library, so their notes
  say things like \"examples of prototyping with Penpot\" and link to
  Penpot's help pages. Cloning one rewrites the text and layer names so
  people only see Ostrae: links to Penpot pages go, credits lose the
  \"for Penpot\" part, and the name itself becomes Ostrae. Files people
  import themselves are never touched."
  (:require
   [clojure.string :as str]
   [clojure.walk :as walk]))

(def ^:private link-re
  "A link or address that points at Penpot."
  #"(?i)(?:https?://|www\.)\S*penpot\S*|\S+@penpot\.app\.?")

(def ^:private phrase-rules
  "Credits and phrasing that only make sense about Penpot, rewritten
  before the name itself is."
  [[#"(?i)\bPorting to Penpot\b" "Porting"]
   [#"(?i)\bPenpot port\b" "Port"]
   [#"(?i)\s+for Penpot\b" ""]
   [#"(?i)\boriginal \.penpot file\b" "original file"]
   [#"(?i)\.penpot\b" ""]])

(defn- match-case
  "\"Ostrae\" in the letter case of the `found` spelling of Penpot."
  [found]
  (cond
    (= found (str/upper-case found)) "OSTRAE"
    (Character/isUpperCase (.charAt ^String found 0)) "Ostrae"
    :else "ostrae"))

(defn rebrand-text
  "`s` with Penpot's links removed and its name replaced by Ostrae."
  [s]
  (if (and (string? s) (re-find #"(?i)penpot" s))
    (as-> s s
      (str/replace s link-re "")
      (reduce (fn [s [re replacement]] (str/replace s re replacement)) s phrase-rules)
      (str/replace s #"(?i)penpot" match-case))
    s))

(defn- trim-dangling-label
  "A label such as \"Learn more: \" loses its colon when the link after it
  was removed."
  [s]
  (str/replace s #"\s*:\s*$" ""))

(defn- rebrand-paragraph
  "Rewrites the text runs of a paragraph. A run that held only a Penpot
  link becomes empty, and the label before it drops its colon."
  [{:keys [children] :as paragraph}]
  (let [texts    (mapv :text children)
        rewrites (mapv rebrand-text texts)
        emptied  (set (keep-indexed (fn [i t]
                                      (when (and (string? t)
                                                 (not (str/blank? t))
                                                 (str/blank? (nth rewrites i))
                                                 (re-find link-re t))
                                        i))
                                    texts))
        children (into []
                       (map-indexed
                        (fn [i child]
                          (cond-> child
                            (contains? child :text)
                            (assoc :text (cond-> (nth rewrites i)
                                           (contains? emptied (inc i)) trim-dangling-label)))))
                       children)]
    (assoc paragraph :children children)))

(defn- rebrand-form
  [form]
  (if (map? form)
    (cond-> form
      (and (= "paragraph" (:type form)) (vector? (:children form)))
      (rebrand-paragraph)

      (string? (:text form))
      (update :text rebrand-text)

      (string? (:name form))
      (update :name rebrand-text))
    form))

(defn rebrand-data
  "File data with every text run and layer, page, component and style name
  rebranded. A pre-order walk, so a paragraph sees its links before its
  runs are rewritten on their own."
  [data]
  (walk/prewalk rebrand-form data))

(def ^:private logo-name-re
  "The layer names Penpot's own logo and icons carry in its files."
  #"(?i)^penpot(?:[\s_-]*(?:logo|icon|isotype|imagotype)[\w\s-]*)?$")

(defn penpot-logo?
  "Whether `shape` is a drawing of Penpot's logo: a graphic (never a text)
  named after it."
  [{:keys [type name]}]
  (and (not= :text type)
       (string? name)
       (boolean (re-find logo-name-re (str/trim name)))))

(defn- with-descendants
  [objects ids]
  (loop [pending (vec ids) found #{}]
    (if-let [id (peek pending)]
      (recur (into (pop pending) (get-in objects [id :shapes]))
             (conj found id))
      found)))

(defn drop-penpot-logos
  "`objects` without the shapes that draw Penpot's logo, nor anything
  inside them, and without their ids in their parents' children."
  [objects]
  (let [logos (into #{} (comp (filter penpot-logo?) (map :id)) (vals objects))]
    (if (empty? logos)
      objects
      (let [gone (with-descendants objects logos)]
        (reduce-kv (fn [acc id shape]
                     (cond
                       (contains? gone id)
                       (dissoc acc id)

                       (some gone (:shapes shape))
                       (assoc acc id (update shape :shapes #(into [] (remove gone) %)))

                       :else
                       acc))
                   objects
                   objects)))))

(defn rebrand-pages
  "The pages of a file rebranded: Penpot's logo drawings removed, then
  every text and name rewritten."
  [pages-index]
  (rebrand-data
   (reduce-kv (fn [acc id page]
                (assoc acc id (cond-> page
                                (map? (:objects page))
                                (update :objects drop-penpot-logos))))
              pages-index
              pages-index)))
