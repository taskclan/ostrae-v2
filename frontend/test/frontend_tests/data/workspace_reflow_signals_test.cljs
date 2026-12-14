;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.data.workspace-reflow-signals-test
  "Which text updates raise `:text/reflow`. A text the renderer never measures
  must not be signalled: its bridge would stay pending and every layout wait
  would run to its timeout."
  (:require
   [app.common.uuid :as uuid]
   [app.main.data.workspace.reflow.signals :as signals]
   [cljs.test :as t :include-macros true]))

(def ^:private page-id (uuid/next))
(def ^:private text-id (uuid/next))

(defn- text-ids
  [features before after]
  (let [state   {:features features :current-page-id page-id}
        objects {text-id (merge {:id text-id :type :text :name "Text"} before)}
        changed {text-id (merge (get objects text-id) after)}]
    (:text-ids (signals/reflow-ids state page-id objects changed [text-id] {}))))

(t/deftest wasm-skips-a-text-resized-to-fixed
  ;; Resizing an auto-height text makes it fixed, which wasm never re-measures.
  (t/is (nil? (text-ids #{"render-wasm/v1"}
                        {:grow-type :auto-height :width 300 :height 48}
                        {:grow-type :fixed :width 64 :height 64}))))

(t/deftest wasm-signals-a-text-made-auto-sized
  (t/is (= [text-id] (text-ids #{"render-wasm/v1"}
                               {:grow-type :fixed :width 64 :height 64}
                               {:grow-type :auto-height :width 300}))))

(t/deftest wasm-signals-new-content-of-an-auto-sized-text
  (t/is (= [text-id] (text-ids #{"render-wasm/v1"}
                               {:grow-type :auto-width :content {:a 1}}
                               {:content {:a 2}}))))

(t/deftest dom-renderer-signals-a-text-resized-to-fixed
  ;; The DOM renderer measures every changed text, fixed or not.
  (t/is (= [text-id] (text-ids #{}
                               {:grow-type :auto-height :width 300 :height 48}
                               {:grow-type :fixed :width 64 :height 64}))))
