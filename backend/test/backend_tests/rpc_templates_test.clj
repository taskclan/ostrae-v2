;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns backend-tests.rpc-templates-test
  (:require
   [app.rpc :as-alias rpc]
   [backend-tests.helpers :as th]
   [clojure.test :as t]))

(t/use-fixtures :once th/state-init)
(t/use-fixtures :each th/database-reset)

(def ^:private board-data
  "[\"^ \",\"~:type\",\"~:copied-shapes\",\"~:note\",\"Café ✓\"]")

(defn- create-params
  [profile-id team-id]
  {::th/type :create-team-template
   ::rpc/profile-id profile-id
   :team-id team-id
   :name "Summer flyer"
   :category "flyer"
   :width 794
   :height 1123
   :thumbnail "data:image/png;base64,AAAA"
   :data board-data})

(t/deftest team-template-crud
  (let [prof    (th/create-profile* 1 {:is-active true})
        team-id (:default-team-id prof)
        created (th/command! (create-params (:id prof) team-id))]

    (t/testing "create returns the template without its data"
      (t/is (nil? (:error created)))
      (t/is (= "Summer flyer" (-> created :result :name)))
      (t/is (not (contains? (:result created) :data))))

    (t/testing "the list carries the thumbnail but not the data"
      (let [out  (th/command! {::th/type :get-team-templates
                               ::rpc/profile-id (:id prof)
                               :team-id team-id})
            rows (:result out)]
        (t/is (nil? (:error out)))
        (t/is (= 1 (count rows)))
        (t/is (= "data:image/png;base64,AAAA" (-> rows first :thumbnail)))
        (t/is (not (contains? (first rows) :data)))))

    (t/testing "one template returns its data intact, unicode included"
      (let [out (th/command! {::th/type :get-team-template
                              ::rpc/profile-id (:id prof)
                              :id (-> created :result :id)})]
        (t/is (nil? (:error out)))
        (t/is (= board-data (-> out :result :data)))))

    (t/testing "delete removes it"
      (let [out (th/command! {::th/type :delete-team-template
                              ::rpc/profile-id (:id prof)
                              :id (-> created :result :id)})]
        (t/is (nil? (:error out)))
        (t/is (empty? (:result (th/command! {::th/type :get-team-templates
                                             ::rpc/profile-id (:id prof)
                                             :team-id team-id}))))))))

(t/deftest team-templates-stay-inside-the-team
  (let [owner    (th/create-profile* 1 {:is-active true})
        stranger (th/create-profile* 2 {:is-active true})
        team-id  (:default-team-id owner)
        created  (th/command! (create-params (:id owner) team-id))
        tmpl-id  (-> created :result :id)]

    (t/testing "a non-member can't list, read, save or delete"
      (doseq [params [{::th/type :get-team-templates
                       ::rpc/profile-id (:id stranger)
                       :team-id team-id}
                      {::th/type :get-team-template
                       ::rpc/profile-id (:id stranger)
                       :id tmpl-id}
                      (create-params (:id stranger) team-id)
                      {::th/type :delete-team-template
                       ::rpc/profile-id (:id stranger)
                       :id tmpl-id}]]
        (let [error (:error (th/command! params))]
          (t/is (th/ex-info? error))
          (t/is (= :not-found (th/ex-type error))))))

    (t/testing "a viewer can use templates but not save them"
      (let [viewer (th/create-profile* 3 {:is-active true})]
        (th/create-team-role* {:team-id team-id
                               :profile-id (:id viewer)
                               :role :viewer})
        (t/is (nil? (:error (th/command! {::th/type :get-team-template
                                          ::rpc/profile-id (:id viewer)
                                          :id tmpl-id}))))
        (t/is (= :not-found
                 (th/ex-type (:error (th/command! (create-params (:id viewer) team-id))))))))

    (t/testing "an unknown category is refused"
      (let [error (:error (th/command! (assoc (create-params (:id owner) team-id)
                                              :category "nope")))]
        (t/is (= :validation (th/ex-type error)))))))
