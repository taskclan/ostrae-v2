;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.pending-template-test
  (:require
   [app.main.ui.dashboard.template-picker :as tp]
   [app.main.ui.workspace.pending-template :as pt]
   [cljs.test :as t :include-macros true]))

(def ^:private file-id #uuid "00000000-0000-0000-0000-000000000001")

(def ^:private kin-ready
  {:enabled true :token-valid true :connection-status "disconnected" :connection-requested false})

(t/deftest waits-for-the-file-it-was-made-for
  (t/is (= :wait (pt/next-step {:file-id #uuid "00000000-0000-0000-0000-000000000002" :kind :team}
                               file-id kin-ready 0))))

(t/deftest a-team-template-is-pasted-without-kin
  (t/is (= :paste (pt/next-step {:file-id file-id :kind :team} file-id {} 0))))

(t/deftest an-ostrae-template-connects-kin-then-places
  (let [pending {:file-id file-id :kind :builtin :id "retro-market-flyer"}]
    (t/is (= :connect (pt/next-step pending file-id kin-ready 0)))
    (t/is (= :wait (pt/next-step pending file-id (assoc kin-ready :connection-requested true) 1000)))
    (t/is (= :place (pt/next-step pending file-id (assoc kin-ready :connection-status "connected") 1000)))
    (t/is (= :timeout (pt/next-step pending file-id (assoc kin-ready :connection-requested true) 60000)))))

(t/deftest an-ostrae-template-needs-a-kin-key
  (let [pending {:file-id file-id :kind :builtin :id "retro-market-flyer"}]
    (t/is (= :no-kin (pt/next-step pending file-id (assoc kin-ready :token-valid false) 0)))
    (t/is (= :no-kin (pt/next-step pending file-id {} 0)))))

(t/deftest new-files-from-the-projects-page-go-to-drafts
  (let [team    #uuid "00000000-0000-0000-0000-0000000000aa"
        drafts  #uuid "00000000-0000-0000-0000-0000000000d1"
        other   #uuid "00000000-0000-0000-0000-0000000000d2"
        state   {:current-team-id team
                 :projects {other  {:id other :team-id team :is-default false}
                            drafts {:id drafts :team-id team :is-default true}
                            #uuid "00000000-0000-0000-0000-0000000000d3"
                            {:id #uuid "00000000-0000-0000-0000-0000000000d3"
                             :team-id #uuid "00000000-0000-0000-0000-0000000000bb"
                             :is-default true}}}]
    (t/is (= drafts (tp/drafts-project-id state)))))
