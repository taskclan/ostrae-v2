;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.render-wasm.pending-faces-test
  "A text uploaded while another text's request is already fetching its face
   gets no fetch callback (requests are shared per URL). It must still learn
   when the face arrives, or it stays laid out without its font, which shows
   as blank text until the page reloads."
  (:require
   [app.common.render-wasm.wasm]
   [app.render-wasm.api :as wasm.api]
   [app.render-wasm.api.fonts :as f]
   [beicon.v2.core :as rx]
   [cljs.test :as t :include-macros true]))

(def ^:private bebas {:font-id "gfont-bebas-neue" :weight "400" :style "normal" :emoji? false})
(def ^:private montserrat {:font-id "gfont-montserrat" :weight "700" :style "normal" :emoji? false})

(t/deftest completes-once-every-pending-face-is-stored-or-failed
  (t/async done
    (let [completed? (atom false)]
      (rx/subs! (fn [_])
                (fn [_])
                (fn [] (reset! completed? true))
                (wasm.api/await-pending-faces #{bebas montserrat} 1000))
      (rx/push! f/font-stored-stream bebas)
      (t/is (false? @completed?) "still waiting for the second face")
      (rx/push! f/font-storage-failed-stream montserrat)
      (js/setTimeout
       (fn []
         (t/is (true? @completed?) "a failed face counts as resolved")
         (done))
       0))))

(t/deftest ignores-faces-it-was-not-waiting-for
  (t/async done
    (let [completed? (atom false)]
      (rx/subs! (fn [_]) (fn [_]) #(reset! completed? true)
                (wasm.api/await-pending-faces #{bebas} 1000))
      (rx/push! f/font-stored-stream montserrat)
      (js/setTimeout
       (fn []
         (t/is (false? @completed?))
         (rx/push! f/font-stored-stream bebas)
         (js/setTimeout
          (fn []
            (t/is (true? @completed?))
            (done))
          0))
       0))))

(t/deftest gives-up-after-the-timeout
  (t/async done
    (let [completed? (atom false)]
      (rx/subs! (fn [_]) (fn [_]) #(reset! completed? true)
                (wasm.api/await-pending-faces #{bebas} 20))
      (js/setTimeout
       (fn []
         (t/is (true? @completed?) "a face that never arrives doesn't hold the relayout forever")
         (done))
       60))))

(t/deftest nothing-pending-completes-at-once
  (t/async done
    (rx/subs! (fn [_]) (fn [_])
              (fn []
                (t/is true)
                (done))
              (wasm.api/await-pending-faces #{}))))

(def ^:private nunito-font
  {:font-id "gfont-nunito" :font-variant-id "regular" :font-weight "400" :font-style "normal"})

(t/deftest a-text-laid-out-before-its-face-is-redrawn-when-the-face-arrives
  ;; The upload that only measures a text drops the font request: the text
  ;; still has to be laid out again once another upload's request stores it.
  (let [relaid (atom [])
        renders (atom 0)
        id (random-uuid)
        key (f/font-data-key (f/make-font-data nunito-font))]
    (with-redefs [f/font-ready? (constantly false)
                  f/force-update-text-layout #(swap! relaid conj %)
                  app.common.render-wasm.wasm/live? (constantly true)
                  wasm.api/request-render (fn [_] (swap! renders inc))]
      (wasm.api/note-texts-waiting-for-faces id [nunito-font])
      (wasm.api/relayout-texts-for-face {:font-id "gfont-other" :weight 400 :style 0 :emoji? false})
      (t/is (= [] @relaid) "another face changes nothing")
      (wasm.api/relayout-texts-for-face key)
      (t/is (= [id] @relaid))
      (t/is (= 1 @renders))
      (wasm.api/relayout-texts-for-face key)
      (t/is (= [id] @relaid) "each wait is answered once"))))

(t/deftest a-text-whose-face-is-ready-is-not-kept-waiting
  (let [relaid (atom [])
        id (random-uuid)]
    (with-redefs [f/font-ready? (constantly true)
                  f/force-update-text-layout #(swap! relaid conj %)
                  app.common.render-wasm.wasm/live? (constantly true)]
      (wasm.api/note-texts-waiting-for-faces id [nunito-font])
      (wasm.api/relayout-texts-for-face (f/font-data-key (f/make-font-data nunito-font)))
      (t/is (= [] @relaid)))))
