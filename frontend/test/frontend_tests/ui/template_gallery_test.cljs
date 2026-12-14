;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.template-gallery-test
  (:require
   [app.main.ui.workspace.sidebar.template-gallery :as tg]
   [cljs.test :as t :include-macros true]))

(def ^:private templates
  [{:id "a" :category "flyer" :width 559 :height 794}
   {:id "b" :category "social" :width 1080 :height 1080}
   {:id "c" :category "flyer" :width 794.4 :height 1122.6}])

(t/deftest all-keeps-every-template
  (t/is (= ["a" "b" "c"] (map :id (tg/filter-templates templates "all")))))

(t/deftest a-category-keeps-only-its-templates
  (t/is (= ["a" "c"] (map :id (tg/filter-templates templates "flyer"))))
  (t/is (= [] (tg/filter-templates templates "banner")))
  (t/is (= [] (tg/filter-templates nil "flyer"))))

(t/deftest sizes-read-as-whole-units
  (t/is (= "794 × 1123" (tg/template-size (nth templates 2)))))

(t/deftest categories-have-plain-labels
  (t/is (= "Invitations" (tg/category-label "invitation")))
  (t/is (= "mystery" (tg/category-label "mystery"))))

(t/deftest every-saveable-category-is-one-the-backend-accepts
  ;; Mirrors app.rpc.commands.templates/valid-categories.
  (t/is (= #{"flyer" "poster" "invitation" "social" "banner" "card" "stationery"
             "presentation" "other"}
           (set (map first (rest tg/categories))))))
