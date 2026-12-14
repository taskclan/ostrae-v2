;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.kin-panel-events-test
  (:require
   [app.main.ui.workspace.sidebar.ai-panel :as ai]
   [cljs.test :as t :include-macros true]))

(t/deftest parse-events-reads-a-complete-last-event
  ;; The stream ends each event with a blank line: the last one is complete.
  (t/is (= [[{:type "error" :error "Invalid key."}] ""]
           (ai/parse-events "data: {\"type\":\"error\",\"error\":\"Invalid key.\"}\n\n"))))

(t/deftest parse-events-keeps-an-unfinished-event
  (let [[events rest] (ai/parse-events "data: {\"type\":\"tool\",\"summary\":\"Reading\"}\n\ndata: {\"type\":\"do")]
    (t/is (= [{:type "tool" :summary "Reading"}] events))
    (t/is (= "data: {\"type\":\"do" rest))))

(t/deftest parse-events-reads-the-rest-at-the-end-of-a-stream
  (t/is (= [[{:type "done" :text "Added a board." :steps 2}] ""]
           (ai/parse-events "data: {\"type\":\"done\",\"text\":\"Added a board.\",\"steps\":2}" true))))

(t/deftest parse-events-skips-broken-and-empty-chunks
  (t/is (= [[{:type "text" :text "Hi"}] ""]
           (ai/parse-events "data: {broken\n\n: comment\n\ndata: {\"type\":\"text\",\"text\":\"Hi\"}\n\n"))))

(t/deftest format-prompt-names-the-piece-and-size
  (t/is (= "Design an A4 flyer (794 × 1123) for " (ai/format-prompt "flyer" "A4")))
  (t/is (= "Design a business card (336 × 192) for " (ai/format-prompt "stationery" "Business card"))))

(t/deftest format-prompt-falls-back-to-the-usual-size
  (t/is (= "Design a 5 × 7 in invitation (480 × 672) for " (ai/format-prompt "invitation" "Poster"))))

(t/deftest send-blocked-reason-allows-sending-when-kin-can-connect
  ;; Not connected yet is fine: sending connects Kin first.
  (t/is (nil? (ai/send-blocked-reason true {:enabled true :token-valid true
                                            :connection-status "disconnected"}))))

(t/deftest send-blocked-reason-explains-what-is-missing
  (t/is (= "Checking Kin…" (ai/send-blocked-reason nil {:enabled true :token-valid true})))
  (t/is (re-find #"switched on" (ai/send-blocked-reason false {:enabled true :token-valid true})))
  (t/is (re-find #"MCP key" (ai/send-blocked-reason true {:enabled false})))
  (t/is (re-find #"MCP key" (ai/send-blocked-reason true {:enabled true :token-valid false}))))
