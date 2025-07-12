const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const admin = require("firebase-admin");

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());


const decodedKey = Buffer.from(process.env.FB_SERVICE_KEY, 'base64').toString('utf8');
const serviceAccount = JSON.parse(decodedKey);

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});


//MONGODB
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.9yj1zgc.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {
    try {
        // Connect the client to the server	(optional starting in v4.7)

        const db = client.db('priceTrackerDB'); // database name
        const usersCollection = db.collection('users');
        const productsCollection = db.collection('products');
        const adsCollection = db.collection('ads');
        const watchlistCollection = db.collection('watchlist');
        const ordersCollection = db.collection('orders');
        const reviewsCollection = db.collection('reviews');

        //token middleware
        const verifyFirebaseToken = async (req, res, next) => {
            const authHeader = req.headers.authorization;
            if (!authHeader) {
                return res.status(401).send({ message: 'unauthorized access' })
            }
            const token = authHeader.split(' ')[1];
            if (!token) {
                return res.status(401).send({ message: 'unauthorized access' })
            }

            // verify the token
            try {
                const decoded = await admin.auth().verifyIdToken(token);
                req.decoded = decoded;
                next();
            }
            catch (error) {
                return res.status(403).send({ message: 'forbidden access' })
            }
        }

        //user xtra for userrole
        app.get('/api/user/role/:email', async (req, res) => {
            const email = req.params.email;
            const user = await usersCollection.findOne({ email });
            res.send({ role: user?.role || 'user' });
        });

        app.patch('/api/user/role/:email', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            const email = req.params.email;
            const { role } = req.body;
            const result = await usersCollection.updateOne(
                { email },
                { $set: { role } }
            );
            res.send(result);
        });

        // GET all users with optional search and pagination
        app.get('/api/admin/users', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const search = req.query.search || '';
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 10;
                const skip = (page - 1) * limit;

                const query = {
                    $or: [
                        { name: { $regex: search, $options: 'i' } },
                        { email: { $regex: search, $options: 'i' } }
                    ]
                };

                const total = await usersCollection.countDocuments(query);
                const users = await usersCollection
                    .find(query)
                    .skip(skip)
                    .limit(limit)
                    .project({ name: 1, email: 1, role: 1, photoURL: 1, createdAt: 1 })
                    .toArray();

                res.json({
                    users,
                    total,
                    page,
                    pages: Math.ceil(total / limit)
                });
            } catch (err) {
                console.error('Error fetching users:', err);
                res.status(500).json({ message: 'Server error' });
            }
        });

        // PATCH update user role
        app.patch('/api/admin/users/:id', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const userId = req.params.id;
                const { role } = req.body;

                if (!['user', 'vendor', 'admin'].includes(role)) {
                    return res.status(400).json({ message: 'Invalid role' });
                }

                const result = await usersCollection.updateOne(
                    { _id: new ObjectId(userId) },
                    { $set: { role } }
                );

                if (result.modifiedCount === 0) {
                    return res.status(404).json({ message: 'User not found or role unchanged' });
                }

                res.json({ message: 'User role updated successfully' });
            } catch (err) {
                console.error('Error updating role:', err);
                res.status(500).json({ message: 'Server error' });
            }
        });


        //product api
        app.get('/api/products', async (req, res) => {
            try {
                const { sort = 'desc', date, startDate, endDate, page = 1, limit = 10 } = req.query;
                const skip = (parseInt(page) - 1) * parseInt(limit);

                const query = { status: 'approved' };

                if (date) {
                    query.date = date;
                } else if (startDate && endDate) {
                    query.date = { $gte: startDate, $lte: endDate };
                }

                const sortOrder = sort === 'asc' ? 1 : -1;

                const total = await productsCollection.countDocuments(query);
                const products = await productsCollection
                    .find(query)
                    .sort({ price: sortOrder })
                    .skip(skip)
                    .limit(parseInt(limit))
                    .toArray();

                res.json({ products, total, pages: Math.ceil(total / limit), page: parseInt(page) });
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch products' });
            }
        });


        //admin products
        // GET all products
        app.get('/api/admin/products', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const products = await productsCollection
                    .find()
                    .sort({ date: -1 })
                    .toArray();
                res.json(products);
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch products' });
            }
        });

        // PATCH approve or reject product
        app.patch('/api/admin/products/:id', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const productId = req.params.id;
                const { status } = req.body;

                if (!['approved', 'pending', 'rejected'].includes(status)) {
                    return res.status(400).json({ message: 'Invalid status' });
                }

                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(productId) },
                    { $set: { status } }
                );

                res.json({ message: 'Product status updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating product status' });
            }
        });

        // PATCH rejection with reason
        app.patch('/api/admin/products/:id/rejection', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const productId = req.params.id;
                const { feedback } = req.body;

                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(productId) },
                    {
                        $set: {
                            status: 'rejected',
                            rejectionFeedback: feedback,
                        }
                    }
                );

                res.json({ message: 'Product rejected with feedback', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error rejecting product' });
            }
        });

        // DELETE product
        app.delete('/api/admin/products/:id', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const productId = req.params.id;
                const result = await productsCollection.deleteOne({ _id: new ObjectId(productId) });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Product not found' });
                }

                res.json({ message: 'Product deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting product' });
            }
        });

        // GET all advertisements
        app.get('/api/admin/advertisements', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const ads = await adsCollection
                    .find()
                    .sort({ createdAt: -1 })
                    .toArray();

                res.json(ads);
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch advertisements' });
            }
        });

        // PATCH ad status
        app.patch('/api/admin/advertisements/:id', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const adId = req.params.id;
                const { status } = req.body;

                if (!['approved', 'pending', 'rejected'].includes(status)) {
                    return res.status(400).json({ message: 'Invalid status' });
                }

                const result = await adsCollection.updateOne(
                    { _id: new ObjectId(adId) },
                    { $set: { status } }
                );

                res.json({ message: 'Ad status updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating ad status' });
            }
        });

        // DELETE advertisement
        app.delete('/api/admin/advertisements/:id', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const adId = req.params.id;
                const result = await adsCollection.deleteOne({ _id: new ObjectId(adId) });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Advertisement not found' });
                }

                res.json({ message: 'Advertisement deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting advertisement' });
            }
        });
        // GET all orders
        app.get('/api/admin/orders', verifyFirebaseToken, requireRole('admin'), async (req, res) => {
            try {
                const orders = await ordersCollection
                    .find()
                    .sort({ date: -1 })
                    .toArray();

                res.json(orders);
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch orders' });
            }
        });



        //users api's
        app.get('/api/user/watchlist', verifyFirebaseToken, async (req, res) => {
            try {
                const email = req.user.email;
                const items = await watchlistCollection.find({ userEmail: email }).toArray();
                res.json(items);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching watchlist' });
            }
        });

        app.post('/api/user/watchlist', verifyFirebaseToken, async (req, res) => {
            try {
                const watchItem = req.body;
                watchItem.userEmail = req.user.email;
                watchItem.addedAt = new Date();

                // Prevent duplicate
                const exists = await watchlistCollection.findOne({
                    userEmail: watchItem.userEmail,
                    productId: watchItem.productId
                });
                if (exists) return res.status(409).json({ message: 'Already in watchlist' });

                const result = await watchlistCollection.insertOne(watchItem);
                res.json({ message: 'Added to watchlist', insertedId: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: 'Error adding to watchlist' });
            }
        });

        app.delete('/api/user/watchlist/:id', verifyFirebaseToken, async (req, res) => {
            try {
                const id = req.params.id;
                const email = req.user.email;

                const result = await watchlistCollection.deleteOne({
                    _id: new ObjectId(id),
                    userEmail: email
                });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Item not found' });
                }

                res.json({ message: 'Removed from watchlist' });
            } catch (err) {
                res.status(500).json({ message: 'Error removing from watchlist' });
            }
        });

        app.get('/api/user/orders', verifyFirebaseToken, async (req, res) => {
            try {
                const email = req.user.email;
                const orders = await ordersCollection.find({ userEmail: email }).sort({ date: -1 }).toArray();
                res.json(orders);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching orders' });
            }
        });

        app.post('/api/user/reviews', verifyFirebaseToken, async (req, res) => {
            try {
                const { productId, comment, rating } = req.body;
                const review = {
                    productId,
                    userEmail: req.user.email,
                    userName: req.user.name,
                    rating: parseInt(rating),
                    comment,
                    createdAt: new Date()
                };
                const result = await reviewsCollection.insertOne(review);
                res.json({ message: 'Review submitted', insertedId: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: 'Error submitting review' });
            }
        });

        app.get('/api/reviews', async (req, res) => {
            const productId = req.query.productId;
            const reviews = await reviewsCollection
                .find({ productId })
                .sort({ createdAt: -1 })
                .toArray();
            res.json(reviews);
        });

        app.get('/api/compare', verifyFirebaseToken, async (req, res) => {
            try {
                const productId = req.query.productId;
                if (!productId) return res.status(400).json({ message: 'Product ID required' });

                const product = await productsCollection.findOne(
                    { _id: new ObjectId(productId) },
                    { projection: { prices: 1, marketName: 1, items: 1 } }
                );

                if (!product || !product.prices) {
                    return res.status(404).json({ message: 'Price history not found' });
                }

                res.json({ marketName: product.marketName, priceHistory: product.prices });
            } catch (err) {
                res.status(500).json({ message: 'Error fetching price comparison' });
            }
        });




        //vendor api's
        app.get('/api/vendor/products', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const products = await productsCollection
                    .find({ vendorEmail: req.user.email })
                    .sort({ createdAt: -1 })
                    .toArray();
                res.json(products);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching products' });
            }
        });

        app.post('/api/vendor/products', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const product = req.body;
                product.vendorEmail = req.user.email;
                product.status = 'pending';
                product.createdAt = new Date();
                const result = await productsCollection.insertOne(product);
                res.json({ message: 'Product submitted for approval', insertedId: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: 'Error adding product' });
            }
        });

        app.put('/api/vendor/products/:id', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const productId = req.params.id;
                const updateData = req.body;

                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(productId), vendorEmail: req.user.email },
                    { $set: updateData }
                );

                res.json({ message: 'Product updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating product' });
            }
        });

        app.delete('/api/vendor/products/:id', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const productId = req.params.id;
                const result = await productsCollection.deleteOne({
                    _id: new ObjectId(productId),
                    vendorEmail: req.user.email
                });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Product not found or unauthorized' });
                }

                res.json({ message: 'Product deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting product' });
            }
        });
        //think about this part
        app.get('/api/vendor/product/:id', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            const id = req.params.id;
            const product = await productsCollection.findOne({ _id: new ObjectId(id) });
            res.send(product);
        });

        app.patch('/api/vendor/product/:id', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            const id = req.params.id;
            const update = req.body;
            const result = await productsCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: update }
            );
            res.send(result);
        });

        ///ads of vendor
        app.post('/api/vendor/advertisements', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const ad = req.body;
                ad.vendorEmail = req.user.email;
                ad.status = 'pending';
                ad.createdAt = new Date();

                const result = await adsCollection.insertOne(ad);
                res.json({ message: 'Advertisement submitted', insertedId: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: 'Error adding ad' });
            }
        });
        app.get('/api/vendor/advertisements', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const ads = await adsCollection
                    .find({ vendorEmail: req.user.email })
                    .sort({ createdAt: -1 })
                    .toArray();
                res.json(ads);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching ads' });
            }
        });
        app.put('/api/vendor/advertisements/:id', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const adId = req.params.id;
                const update = req.body;

                const result = await adsCollection.updateOne(
                    { _id: new ObjectId(adId), vendorEmail: req.user.email },
                    { $set: update }
                );

                res.json({ message: 'Ad updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating ad' });
            }
        });
        app.delete('/api/vendor/advertisements/:id', verifyFirebaseToken, requireRole('vendor'), async (req, res) => {
            try {
                const adId = req.params.id;

                const result = await adsCollection.deleteOne({
                    _id: new ObjectId(adId),
                    vendorEmail: req.user.email
                });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Ad not found or unauthorized' });
                }

                res.json({ message: 'Ad deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting ad' });
            }
        });




        await client.connect();
        // Send a ping to confirm a successful connection
        await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {
        // Ensures that the client will close when you finish/error
        // await client.close();
    }
}
run().catch(console.dir);



// Sample route
app.get('/', (req, res) => {
    res.send('local price tracker Server is running');
});

// Start the server
app.listen(port, () => {
    console.log(`Server is listening on port ${port}`);
});