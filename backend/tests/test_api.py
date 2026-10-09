import os
import tempfile
import unittest
from pathlib import Path
from fastapi.testclient import TestClient

_temp=tempfile.TemporaryDirectory()
os.environ['AJ_DATABASE']=str(Path(_temp.name)/'test.sqlite3')
os.environ['AJ_UPLOADS']=str(Path(_temp.name)/'uploads')
from backend.main import app

class StoreTests(unittest.TestCase):
    def test_catalog_and_not_found(self):
        with TestClient(app) as client:
            self.assertEqual(len(client.get('/api/products').json()),10)
            self.assertEqual(len(client.get('/api/products?category=shrimp').json()),3)
            self.assertEqual(client.get('/api/products?q=fern').json()[0]['id'],'java-fern')
            self.assertEqual(client.get('/api/products/missing').status_code,404)

    def test_accounts_bags_and_isolation(self):
        with TestClient(app) as a,TestClient(app) as b:
            self.assertEqual(a.get('/api/bag').status_code,401)
            creds={'email':'a@example.com','password':'strong-password-123'}
            r=a.post('/api/auth/signup',json=creds)
            self.assertEqual(r.status_code,201)
            self.assertIn('HttpOnly',r.headers['set-cookie'])
            self.assertEqual(a.post('/api/bag/merge',json={'items':{'anubias':2}}).json(),{'anubias':2})
            self.assertEqual(a.post('/api/bag/merge',json={'items':{'anubias':2}}).json(),{'anubias':2})
            self.assertEqual(a.post('/api/bag/change',json={'product_id':'anubias','delta':1}).json(),{'anubias':3})
            self.assertEqual(b.post('/api/auth/signup',json={'email':'b@example.com','password':'different-password'}).status_code,201)
            self.assertEqual(b.get('/api/bag').json(),{})
            self.assertEqual(a.post('/api/bag/change',json={'product_id':'missing','delta':1}).status_code,404)
            self.assertEqual(a.post('/api/bag/merge',json={'items':{'anubias':100}}).status_code,422)
            self.assertEqual(a.post('/api/bag/change',json={'product_id':'anubias','delta':1},headers={'origin':'https://evil.example'}).status_code,403)
            self.assertEqual(a.post('/api/auth/logout',json={}).status_code,200)
            self.assertEqual(a.get('/api/bag').status_code,401)
            self.assertEqual(a.post('/api/auth/login',json={**creds,'password':'wrong-password'}).status_code,401)
            self.assertEqual(a.post('/api/auth/login',json=creds).status_code,200)
            self.assertEqual(a.get('/api/bag').json(),{'anubias':3})
            self.assertEqual(a.post('/api/bag/change',json={'product_id':'anubias','delta':0,'remove':True}).json(),{})



class SellerTests(unittest.TestCase):
    def setUp(self):
        from backend.main import database
        with database() as db:
            self.snapshot=[tuple(r) for r in db.execute('SELECT * FROM products')]
        self.client=TestClient(app,base_url='http://127.0.0.1',client=('127.0.0.1',50001),headers={'X-AJ-Seller':'local'})

    def tearDown(self):
        from backend.main import database
        with database() as db:
            db.execute('DELETE FROM products')
            db.executemany('INSERT INTO products VALUES (?,?,?)',self.snapshot)
        self.client.close()

    def test_create_edit_visibility_and_persistence(self):
        c=self.client
        data={'name':'Test aquatic plant','price':9.99,'category':'plants','description':'A detailed description.','care_steps':['Attach to wood.','Provide low light.'],'status':'hidden'}
        r=c.post('/api/seller/products',json=data)
        self.assertEqual(r.status_code,201,r.text)
        p=r.json();pid=p['id']
        self.assertEqual(c.get('/api/products/'+pid).status_code,404)
        self.assertTrue(any(x['id']==pid for x in c.get('/api/seller/products').json()))
        p['status']='available'
        r=c.put('/api/seller/products/'+pid,json=p)
        self.assertEqual(r.status_code,200,r.text)
        saved=r.json()
        self.assertEqual(c.get('/api/products/'+pid).json()['care_steps'],data['care_steps'])
        self.assertEqual(c.put('/api/seller/products/'+pid,json=p).status_code,409)
        # A new app/catalog installation must retain edits rather than reseed.
        from backend.catalog import install_catalog
        from backend.main import database,ROOT
        from fastapi import FastAPI
        get_all,get_one=install_catalog(FastAPI(),database,ROOT)
        self.assertEqual(get_one(pid)['description'],data['description'])
        self.assertEqual(get_one(pid)['revision'],saved['revision'])
        for invalid in ({**saved,'name':'  '},{**saved,'price':-1},{**saved,'image':'javascript:alert(1)'},{**saved,'care_steps':['']}):
            self.assertEqual(c.put('/api/seller/products/'+pid,json=invalid).status_code,422)

    def test_sold_out_bag_rules(self):
        c=self.client
        c.post('/api/auth/signup',json={'email':'seller-test@example.com','password':'test-password-long'})
        p=c.get('/api/products/anubias').json()
        p['status']='sold_out'
        self.assertEqual(c.put('/api/seller/products/anubias',json=p).status_code,200)
        self.assertEqual(c.get('/api/products/anubias').json()['status'],'sold_out')
        self.assertEqual(c.post('/api/bag/change',json={'product_id':'anubias','delta':1}).status_code,409)
        self.assertEqual(c.post('/api/bag/merge',json={'items':{'anubias':1}}).status_code,422)
        self.assertEqual(c.post('/api/bag/change',json={'product_id':'anubias','delta':0,'remove':True}).status_code,200)

    def test_local_access_restrictions(self):
        self.assertEqual(self.client.get('/api/seller/products').status_code,200)
        with TestClient(app,base_url='http://127.0.0.1',client=('192.168.1.2',5000),headers={'X-AJ-Seller':'local'}) as remote:
            self.assertEqual(remote.get('/api/seller/products').status_code,403)
        with TestClient(app,base_url='http://localhost',client=('127.0.0.1',5000)) as no_header:
            self.assertEqual(no_header.get('/api/seller/products').status_code,403)
        for headers in ({'host':'evil.example'},{'x-forwarded-for':'127.0.0.1'},{'sec-fetch-site':'cross-site'}):
            self.assertEqual(self.client.get('/api/seller/products',headers=headers).status_code,403)
        self.assertEqual(self.client.post('/api/seller/products',headers={'origin':'https://evil.example'},json={'name':'x','price':1}).status_code,403)

    def test_upload_validation_and_serving(self):
        import io
        from PIL import Image
        content=io.BytesIO();Image.new('RGB',(16,16),'green').save(content,format='PNG')
        r=self.client.post('/api/seller/images',content=content.getvalue(),headers={'content-type':'application/octet-stream'})
        self.assertEqual(r.status_code,201,r.text)
        image=self.client.get(r.json()['url'])
        self.assertEqual(image.status_code,200)
        self.assertEqual(image.headers['content-type'],'image/webp')
        self.assertEqual(self.client.post('/api/seller/images',content=b'<svg onload="alert(1)"></svg>').status_code,422)
        self.assertEqual(self.client.post('/api/seller/images',content=b'x'*(8*1024*1024+1)).status_code,413)

if __name__=='__main__':unittest.main()
