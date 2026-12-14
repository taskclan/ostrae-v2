;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns backend-tests.storage-s3-retry-test
  (:require
   [app.storage.s3 :as s3]
   [clojure.test :as t])
  (:import
   java.util.concurrent.ExecutionException
   javax.net.ssl.SSLException
   software.amazon.awssdk.core.exception.SdkClientException
   software.amazon.awssdk.services.s3.model.S3Exception))

(t/deftest a-broken-connection-is-retried
  ;; As the R2 upload failed: an SSL alert wrapped by the SDK and the future.
  (let [ssl    (SSLException. "(bad_record_mac) Received fatal alert: bad_record_mac")
        sdk    (-> (SdkClientException/builder)
                   (.message "Unable to execute HTTP request")
                   (.cause ssl)
                   (.build))
        future (ExecutionException. sdk)]
    (t/is (s3/transient-put-error? future))
    (t/is (s3/transient-put-error? sdk))
    (t/is (s3/transient-put-error? (java.io.IOException. "Connection reset")))))

(t/deftest a-refusal-from-the-service-is-not-retried
  (let [denied (-> (S3Exception/builder)
                   (.message "Access Denied")
                   (.statusCode 403)
                   (.build))]
    (t/is (not (s3/transient-put-error? denied)))
    (t/is (not (s3/transient-put-error? (ExecutionException. denied))))
    (t/is (not (s3/transient-put-error? (IllegalArgumentException. "bad input"))))))
