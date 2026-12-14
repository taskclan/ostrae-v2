;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns backend-tests.binfile-rebrand-test
  (:require
   [app.binfile.rebrand :as rb]
   [clojure.test :as t]))

(t/deftest the-name-becomes-ostrae-in-its-letter-case
  (t/is (= "Prototyping with Ostrae." (rb/rebrand-text "Prototyping with Penpot.")))
  (t/is (= "Usage (in Ostrae)" (rb/rebrand-text "Usage (in Penpot)")))
  (t/is (= "OSTRAE TIPS" (rb/rebrand-text "PENPOT TIPS")))
  (t/is (= "Lucide-icons" (rb/rebrand-text "Lucide-icons"))))

(t/deftest links-to-penpot-go
  (t/is (= "" (rb/rebrand-text "https://help.penpot.app/user-guide/color/")))
  (t/is (= "" (rb/rebrand-text "https://github.com/kemie/penpot-lucide-icons")))
  (t/is (= "Write to " (rb/rebrand-text "Write to support@penpot.app."))))

(t/deftest credits-lose-the-for-penpot-part
  (t/is (= "Port" (rb/rebrand-text "Penpot port")))
  (t/is (= "Porting" (rb/rebrand-text "Porting to Penpot")))
  (t/is (= "Conversion, reorganization of files, and revision of instructions"
           (rb/rebrand-text "Conversion, reorganization of files, and revision of instructions for Penpot")))
  (t/is (= "You can also use the original file you downloaded"
           (rb/rebrand-text "You can also use the original .penpot file you downloaded"))))

(t/deftest other-text-is-left-alone
  (t/is (= "Fresh bread" (rb/rebrand-text "Fresh bread")))
  (t/is (nil? (rb/rebrand-text nil))))

(t/deftest a-label-drops-its-colon-when-its-link-goes
  (let [paragraph {:type "paragraph"
                   :children [{:text "More info about managing color at Penpot: "}
                              {:text "https://help.penpot.app/user-guide/color/"}]}
        data      {:objects {:a {:name "Penpot notes"
                                 :content {:type "root"
                                           :children [{:type "paragraph-set"
                                                       :children [paragraph]}]}}}}
        result    (rb/rebrand-data data)]
    (t/is (= "Ostrae notes" (get-in result [:objects :a :name])))
    (t/is (= ["More info about managing color at Ostrae" ""]
             (->> (get-in result [:objects :a :content :children 0 :children 0 :children])
                  (mapv :text))))))

(t/deftest penpot-logos-are-removed-with-their-contents
  (let [objects {:root  {:id :root :type :frame :name "cover" :shapes [:logo :title :lucide]}
                 :logo  {:id :logo :type :group :name "penpot" :shapes [:path1]}
                 :path1 {:id :path1 :type :path :name "Path"}
                 :title {:id :title :type :text :name "Penpot"}
                 :lucide {:id :lucide :type :group :name "logo" :shapes []}}
        result  (rb/drop-penpot-logos objects)]
    (t/is (= #{:root :title :lucide} (set (keys result))))
    (t/is (= [:title :lucide] (get-in result [:root :shapes])))))

(t/deftest logo-names-are-recognised
  (t/is (rb/penpot-logo? {:type :group :name "penpot"}))
  (t/is (rb/penpot-logo? {:type :svg-raw :name "Penpot logo icon"}))
  (t/is (rb/penpot-logo? {:type :group :name "penpot-icon-black-1"}))
  (t/is (not (rb/penpot-logo? {:type :text :name "Penpot"})))
  (t/is (not (rb/penpot-logo? {:type :group :name "Penpot App Components"}))))
