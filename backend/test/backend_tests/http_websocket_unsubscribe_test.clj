;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns backend-tests.http-websocket-unsubscribe-test
  "Regression: `:unsubscribe-file` used to return the whole connection
  state (which holds core.async-style channels) as the handler result.
  The io loop sends any map result back to the client, so the transit
  encoder failed with `Not supported: class promesa.exec.csp.channel.Channel`.
  The handler must not return a value that gets sent to the client.

  This namespace needs no database: the message bus is stubbed."
  (:require
   [app.common.uuid :as uuid]
   [app.http.websocket :as ws]
   [app.msgbus :as mbus]
   [app.util.websocket :as util-ws]
   [clojure.test :as t]
   [promesa.exec.csp :as sp]))

(t/deftest unsubscribe-file-returns-nothing-to-send
  (let [file-id    (uuid/next)
        profile-id (uuid/next)
        state      (atom {::ws/profile-subscription {:channel (sp/chan)}
                          ::ws/file-subscription {:file-id file-id
                                                  :channel (sp/chan)
                                                  :topic file-id}})
        wsp        {::util-ws/id (uuid/next)
                    ::util-ws/state state
                    ::ws/profile-id profile-id
                    ::ws/session-id (uuid/next)}
        cfg        {::mbus/msgbus ::stub-bus}
        handler    (get-method ws/handle-message :unsubscribe-file)]

    (with-redefs [mbus/pub!   (fn [& _] nil)
                  mbus/purge! (fn [& _] nil)]
      (let [result (handler cfg wsp {:file-id file-id})]
        (t/is (nil? result)
              "a map result would be encoded and sent to the client")
        (t/is (nil? (::ws/file-subscription @state))
              "the file subscription is still removed")))))
